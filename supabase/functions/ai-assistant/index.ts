// supabase/functions/ai-assistant/index.ts
//
// 5.12.224: the AI assistant on the SERVER, for the phone Owner app and Manager app (Peter, 7 Dec
// 2026). The Back Office assistant (api/ai.js + src/lib/aiTools.js) runs its tools in the browser,
// which a phone app does not have; here the model AND its tools run on the server, read only, with
// the service role, and every venue a tool names is checked against the caller's own list first.
//
//   POST { messages: [{ role, content }], ops_location_id?, pin? }   token in Authorization.
//   200  { reply, tools_used: [names], venue_ids_read: [ids] }
//   429  { error, code: 'ai_limit' }   the AI allowance said no (its words, shown as they are)
//
// WHO MAY ASK (no config.toml: functions deploy with --no-verify-jwt, so the check is here):
//   (a) A Back Office login (the Owner app, Back Office): the venues it reaches, by the Owner app's
//       own rule (_shared/ownerSnapshot.js ownerVenueIds: its links, every venue of its company when
//       it is an owner; a super admin capped at 50). Owners, admins and managers see everything;
//       any other office role sees sales without labour or profit.
//   (b) A Manager app device paired to ops_location_id (ops_devices): the staff PIN is REQUIRED and
//       read here against staff_members (as manager-approve resolveOperator does); a staff id from
//       the phone is never trusted. The PIN holder's role gives the level (_shared/managerAccess.js
//       roleFlags): owner and manager full, supervisor without labour or profit, staff refused.
//       One venue only: the one the device is paired to.
// Every Anthropic call goes through the AI spend meter (_shared/aiMeter.ts aiFetch, 'assistant').

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { aiFetch } from '../_shared/aiMeter.ts';
import { ownerVenueIds, venueMeta } from '../_shared/ownerSnapshot.js';
import { roleFlags } from '../_shared/managerAccess.js';
import {
  resolvePeriod, comparePeriod, chunkDays, sumTrading, combineByCurrency, salesPeriodResult, compareResult,
  venueToday, weekdayName, clockOf, countedChecks, detailView, summariseNow, levelOf, levelForOfficeRole,
  stripForLevel, toolsFor, pickVenues, buildSystemPrompt, cleanMessages, runAgent, moneyText,
  DETAIL_CHECK_COLS, MAX_DETAIL_DAYS, MAX_DETAIL_ROWS, TOO_MANY_WORDS, NO_REPORTS_WORDS, ASSISTANT_MODEL, ASSISTANT_MAX_TOKENS,
} from '../_shared/aiAssistantCore.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const ANTHROPIC_API_KEY = Deno.env.get('ANTHROPIC_API_KEY') ?? '';
const ops = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
const platform = createClient(Deno.env.get('PLATFORM_SUPABASE_URL') ?? '', Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MODEL_TIMEOUT_MS = 40000;
const READ_TIMEOUT_MS = 25000;
const PARALLEL_READS = 6;

type Venue = { id: string; name: string; currency: string; clock: { timeZone: string; dayStart: string }; demo: boolean };
type Caller = { kind: 'office' | 'device'; level: 'full' | 'view'; allowed: string[]; userId: string | null; who: string | null };

// ── who is asking ────────────────────────────────────────────────────────────────────────────

// The PIN is read here, against this venue's staff (manager-approve resolveOperator's rule): an
// active row first, so a stale inactive duplicate cannot shadow a live PIN.
async function resolveOperator(loc: string, pin: string) {
  if (!pin) return null;
  const { data: rows } = await ops.from('staff_members').select('id, name, role, permissions, active, auth_user_id').eq('location_id', loc).eq('pin', String(pin)).limit(5);
  return (rows || []).find((r: any) => r.active !== false) || null;
}

// The venues a Back Office login reaches: the Owner app's list (owner-snapshot).
async function officeVenues(user: any): Promise<{ ids: string[]; role: string | null }> {
  const { data: prof } = await ops.from('user_profiles').select('role, org_id').eq('id', user.id).maybeSingle();
  const role = (prof as any)?.role ?? null;
  if (role === 'super_admin') {
    const { data } = await ops.from('locations').select('id').order('id').limit(50);
    return { ids: (data ?? []).map((l: any) => l.id), role };
  }
  const { data } = await ops.from('user_locations').select('location_id').eq('user_id', user.id);
  const linkedIds = [...new Set((data ?? []).map((r: any) => r.location_id))] as string[];
  let companyVenues: { id: string; org_id: string | null }[] = [];
  if (role === 'owner' && (prof as any)?.org_id) {
    const { data: own, error } = await ops.from('locations').select('id, org_id').eq('org_id', (prof as any).org_id).order('id');
    if (error) throw new Error(`Could not read the company's venues: ${error.message}`);
    companyVenues = (own ?? []).map((l: any) => ({ id: l.id, org_id: l.org_id ?? null }));
  }
  return { ids: ownerVenueIds({ user, profile: prof ?? null, linkedIds, companyVenues }), role };
}

async function whoIsAsking(req: Request, loc: string, pin: string): Promise<{ ok: true; caller: Caller } | { ok: false; res: Response }> {
  const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim();
  if (!token) return { ok: false, res: json({ error: 'Sign in to use the AI assistant.' }, 401) };
  if (token === SERVICE_ROLE) return { ok: false, res: json({ error: 'The AI assistant answers people, not servers.' }, 403) };
  const { data: { user } } = await ops.auth.getUser(token);
  if (!user) return { ok: false, res: json({ error: 'Sign in to use the AI assistant.' }, 401) };

  // (b) A Manager app device paired to this venue: the PIN decides who is asking.
  if (loc) {
    const { data: dev } = await ops.from('ops_devices').select('id').eq('device_uid', user.id).eq('location_id', loc).eq('active', true).not('claimed_at', 'is', null).maybeSingle();
    if (dev) {
      if (!pin) return { ok: false, res: json({ error: 'Enter your PIN to use the AI assistant.' }, 403) };
      const op: any = await resolveOperator(loc, pin);
      if (!op) return { ok: false, res: json({ error: 'PIN not recognised' }, 403) };
      const level = levelOf(roleFlags(op.role, op.permissions));
      if (level === 'none') return { ok: false, res: json({ error: NO_REPORTS_WORDS }, 403) };
      return { ok: true, caller: { kind: 'device', level, allowed: [loc], userId: UUID.test(String(op.auth_user_id || '')) ? String(op.auth_user_id) : null, who: op.name || null } };
    }
  }
  if (user.is_anonymous) return { ok: false, res: json({ error: 'This device is not paired to that venue.' }, 403) };

  // (a) A Back Office login: the venues it reaches.
  const { ids, role } = await officeVenues(user);
  if (!ids.length) return { ok: false, res: json({ error: 'No venues are linked to your account yet.' }, 403) };
  if (loc && !ids.includes(loc)) return { ok: false, res: json({ error: 'That venue is not one of yours.' }, 403) };
  return { ok: true, caller: { kind: 'office', level: levelForOfficeRole(role) as 'full' | 'view', allowed: ids, userId: user.id, who: null } };
}

// Names, clocks and currencies: the Platform locations row (the reports' and Xero's clock), then the
// Ops row (manager-snapshot's currency), then the workforce setting.
async function readVenues(ids: string[]): Promise<Record<string, Venue>> {
  const orFilter = ids.flatMap((id) => [`ops_location_id.eq.${id}`, `id.eq.${id}`]).join(',');
  const [{ data: plocs, error: pErr }, { data: orows }, { data: vsRows }] = await Promise.all([
    platform.from('locations').select('id, ops_location_id, name, timezone, currency, business_day_start').or(orFilter),
    ops.from('locations').select('id, name, currency, is_demo').in('id', ids),
    ops.from('wf_venue_settings').select('location_id, currency').in('location_id', ids),
  ]);
  if (pErr) throw new Error(`Could not read the venues: ${pErr.message}`);
  const meta: any = venueMeta(ids, plocs ?? [], vsRows ?? []);
  const opsRow: Record<string, any> = {};
  for (const r of orows ?? []) opsRow[(r as any).id] = r;
  const out: Record<string, Venue> = {};
  for (const id of ids) {
    const m = meta[id]; const o = opsRow[id] || {};
    out[id] = {
      id,
      name: (m.found ? m.name : o.name) || o.name || 'Venue',
      currency: String((m.found ? m.currency : (o.currency || m.currency)) || 'GBP').toUpperCase(),
      clock: clockOf({ timeZone: m.tz, dayStart: m.dayStart }),
      demo: o.is_demo === true,
    };
  }
  return out;
}

// ── reads ────────────────────────────────────────────────────────────────────────────────────

// A few at a time: a year for every venue is many trading-report calls.
function limiter(n: number) {
  let active = 0; const queue: (() => void)[] = [];
  const next = () => { active -= 1; queue.shift()?.(); };
  return async <T>(fn: () => Promise<T>): Promise<T> => {
    if (active >= n) await new Promise<void>((r) => queue.push(r));
    active += 1;
    try { return await fn(); } finally { next(); }
  };
}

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

// The Daily trading figures for one venue over one range, in pieces of 120 days sent together.
// Any piece failing fails the answer: never a part total.
async function tradingFor(venueId: string, range: { fromDay: string; toDay: string }, gate: ReturnType<typeof limiter>) {
  const parts = await Promise.all(chunkDays(range.fromDay, range.toDay, 120).map(([from, to]) =>
    gate(() => callFunction('trading-report', { action: 'get', ops_location_id: venueId, from, to }))));
  if (parts.some((p) => !p?.ok)) throw new Error('trading-report did not answer ok');
  return { totals: sumTrading(parts), demo: parts.some((p) => p.demo_left_out) };
}

// Every check closed in the range, 1000 a page, ordered on (closed_at, id); too many says so.
async function checksFor(venue: Venue, range: { fromIso: string; endIso: string }): Promise<{ rows: any[] } | { tooMany: true }> {
  const rows: any[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await ops.from('closed_checks').select(DETAIL_CHECK_COLS)
      .eq('location_id', venue.id).gte('closed_at', range.fromIso).lt('closed_at', range.endIso)
      .order('closed_at').order('id').range(from, from + 999);
    if (error) throw new Error(`Could not read the sales: ${error.message}`);
    rows.push(...(data ?? []));
    if (rows.length > MAX_DETAIL_ROWS) return { tooMany: true };
    if (!data || data.length < 1000) break;
  }
  return { rows };
}

// ── the tools ────────────────────────────────────────────────────────────────────────────────

function toolRunner(caller: Caller, venues: Record<string, Venue>, focusId: string | null, read: Set<string>) {
  const names: Record<string, string> = {};
  for (const v of Object.values(venues)) names[v.id] = v.name;
  const gate = limiter(PARALLEL_READS);
  const nowMs = Date.now();

  return async (name: string, input: any): Promise<unknown> => {
    const out = await (async () => {
      switch (name) {
        case 'list_venues':
          return {
            venues: caller.allowed.map((id) => {
              const v = venues[id]; const today = venueToday(v.clock, nowMs);
              return { id, name: v.name, currency: v.currency, today, weekday: weekdayName(today), time_zone: v.clock.timeZone };
            }),
          };

        case 'get_sales_for_period': {
          const pick = pickVenues(input?.venue, caller.allowed, { allowAll: true, defaultId: null, names });
          if (!pick.ok) return { error: pick.error };
          const compare = input?.compare === 'previous_period' || input?.compare === 'same_period_last_year' ? input.compare : null;
          let failed = false;
          const each = await Promise.all(pick.ids.map(async (id) => {
            const v = venues[id];
            const range = resolvePeriod(input, v.clock, nowMs);
            if (!range.ok) return { id, error: range.error };
            read.add(id);
            try {
              const cr = compare ? comparePeriod(range, compare, v.clock) : null;
              const [now, before] = await Promise.all([tradingFor(id, range, gate), cr ? tradingFor(id, cr, gate) : Promise.resolve(null)]);
              return { id, range, cr, now, before };
            } catch (e) {
              console.error('[ai-assistant] trading', id, (e as Error)?.message);
              failed = true;
              return { id, error: 'failed' };
            }
          }));
          if (failed) return { error: 'The sales report could not be read just now. Try again in a moment.' };
          const bad = each.find((x: any) => x.error);
          if (bad) return { error: (bad as any).error };
          const results = each.map((x: any) => {
            const v = venues[x.id];
            return {
              venue: v.name, venue_id: v.id,
              ...salesPeriodResult(x.range, x.now.totals, v.currency),
              ...(x.cr && x.before ? { compare: compareResult(x.cr, x.now.totals, x.before.totals, v.currency) } : {}),
              ...(x.now.demo ? { demo_left_out: true } : {}),
            };
          });
          const note = 'Net sales are after discounts and refunds, before VAT, tips and service: the Daily trading report figure.';
          if (results.length === 1) return { ...results[0], note };
          // Every venue, and a total per currency (pounds are never added to dollars).
          const totals = combineByCurrency(each.map((x: any) => ({ currency: venues[x.id].currency, totals: x.now.totals }))).map((g) => {
            const m = (n: number) => moneyText(n, g.currency);
            const before = compare ? combineByCurrency(each.filter((x: any) => venues[x.id].currency === g.currency).map((x: any) => ({ currency: g.currency, totals: x.before.totals })))[0] : null;
            return {
              currency: g.currency, venues: g.venues,
              net_sales: m(g.net_sales), gross_sales: m(g.gross_sales), vat: m(g.vat), refunds: m(g.refunds),
              labour_cost: m(g.labour), labour_pct_of_sales: g.labour_pct,
              gross_profit: m(g.gross_profit), operating_profit: m(g.operating_profit), waste: m(g.waste),
              ...(before ? { compare_net_sales: m(before.net_sales), net_sales_change_pct: before.net_sales ? Math.round(((g.net_sales - before.net_sales) / Math.abs(before.net_sales)) * 1000) / 10 : null } : {}),
            };
          });
          return { venues: results.map(({ breakdown, ...rest }: any) => rest), totals_by_currency: totals, note };
        }

        case 'get_sales_detail': {
          const pick = pickVenues(input?.venue, caller.allowed, { allowAll: false, defaultId: focusId, names });
          if (!pick.ok) return { error: pick.error };
          const v = venues[pick.ids[0]];
          const range = resolvePeriod(input, v.clock, nowMs);
          if (!range.ok) return { error: range.error };
          if (range.days > MAX_DETAIL_DAYS) return { error: `Detail is read check by check, ${MAX_DETAIL_DAYS} days at most. Ask for a shorter period, or use get_sales_for_period for the totals.` };
          read.add(v.id);
          const got = await checksFor(v, range);
          if ('tooMany' in got) return { error: TOO_MANY_WORDS };
          const { checks, demoLeft } = countedChecks(got.rows, { demoVenue: v.demo });
          const view = detailView(String(input?.view || 'summary'), checks, { currency: v.currency, clock: v.clock, query: input?.query || '', limit: input?.limit, days: range.days });
          return { venue: v.name, period: range.label, from: range.fromDay, to: range.toDay, ...view, ...(demoLeft ? { demo_left_out: true } : {}) };
        }

        case 'get_venue_now': {
          const pick = pickVenues(input?.venue, caller.allowed, { allowAll: false, defaultId: focusId, names });
          if (!pick.ok) return { error: pick.error };
          const id = pick.ids[0];
          read.add(id);
          try {
            const snap = await callFunction('manager-snapshot', { action: 'snapshot', ops_location_id: id });
            return summariseNow(snap, Date.now());
          } catch (e) {
            console.error('[ai-assistant] venue now', id, (e as Error)?.message);
            return { error: 'The live view could not be read just now. Try again in a moment.' };
          }
        }

        default:
          return { error: `There is no tool called ${name}.` };
      }
    })();
    // Labour and profit never reach a caller who may not see them, whatever the model asked.
    return stripForLevel(out, caller.level);
  };
}

// ── the request ──────────────────────────────────────────────────────────────────────────────

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  let body: any; try { body = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
  const loc = typeof body?.ops_location_id === 'string' ? body.ops_location_id.trim() : '';
  if (loc && !UUID.test(loc)) return json({ error: 'That venue is not one of yours.' }, 403);
  const pin = body?.pin != null ? String(body.pin).trim() : '';

  try {
    const who = await whoIsAsking(req, loc, pin);
    if (!who.ok) return who.res;
    const caller = who.caller;

    const msgs = cleanMessages(body?.messages);
    if (!msgs.ok) return json({ error: msgs.error }, 400);
    if (!ANTHROPIC_API_KEY) return json({ error: 'The AI assistant is not set up yet.' }, 503);

    const venues = await readVenues(caller.allowed);
    const focusId = loc && caller.allowed.includes(loc) ? loc : (caller.allowed.length === 1 ? caller.allowed[0] : null);
    const nowMs = Date.now();
    const system = buildSystemPrompt({
      venues: caller.allowed.map((id) => ({ id, name: venues[id].name, currency: venues[id].currency, today: venueToday(venues[id].clock, nowMs) })),
      level: caller.level, who: caller.who, focusId,
    });
    const tools = toolsFor(caller.level);

    // 5.12.222: every call is booked against the AI allowance of the venue asked about (else the first).
    const metered = aiFetch(ops, { feature: 'assistant', locationId: focusId || caller.allowed[0], userId: caller.userId });
    const call = async (reqBody: unknown) => {
      let res: Response;
      try {
        res = await metered('https://api.anthropic.com/v1/messages', {
          method: 'POST',
          signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
          headers: { 'x-api-key': ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
          body: JSON.stringify(reqBody),
        });
      } catch (e) {
        console.error('[ai-assistant] model call', (e as Error)?.message);
        return { ok: false, status: 502, error: 'The assistant could not be reached. Try again.' };
      }
      const out = await res.json().catch(() => null);
      if (!res.ok) {
        // The allowance said no: its own words, as they are.
        if (out?.code === 'ai_limit') return { ok: false, status: 429, error: out?.error?.message || 'The AI allowance for this month is used up.', code: 'ai_limit' };
        console.error('[ai-assistant] model answered', res.status, out?.error?.message);
        return { ok: false, status: 502, error: 'The assistant could not answer just now. Try again in a moment.' };
      }
      return { ok: true, data: out };
    };

    const read = new Set<string>();
    const answer = await runAgent({
      call, runTool: toolRunner(caller, venues, focusId, read), system, tools, messages: msgs.messages,
      model: ASSISTANT_MODEL, maxTokens: ASSISTANT_MAX_TOKENS,
    });
    if (!answer.ok) return json({ error: answer.error, ...(answer.code ? { code: answer.code } : {}) }, answer.status);
    return json({ reply: answer.reply, tools_used: answer.tools_used, venue_ids_read: [...read] });
  } catch (e) {
    console.error('[ai-assistant]', (e as Error)?.message);
    return json({ error: 'The assistant could not answer just now. Try again in a moment.' }, 500);
  }
});
