// supabase/functions/ai-assistant/index.ts
//
// 5.12.224: the AI assistant on the SERVER, for the phone Owner app and Manager app (Peter, 7 Dec
// 2026). The Back Office assistant (api/ai.js + src/lib/aiTools.js) runs its tools in the browser,
// which a phone app does not have; here the model AND its tools run on the server, read only, with
// the service role, and every venue a tool names is checked against the caller's own list first.
//
//   POST { messages: [{ role, content }], ops_location_id?, pin? }   token in Authorization.
//   200  { reply, tools_used: [names], venue_ids_read: [ids], proposals?: [{ name, input }] }
//
// 5.12.256: the Back Office assistant runs here too (Peter, 9 Dec 2026). Every caller gets the venue
// tools (_shared/aiVenueTools.js: menu and allergens, 86 and stock, order queue, recent orders,
// activity, waiting list, SOPs). A Back Office login that sends surface 'office' with the venue it
// has open may also ASK for three changes (add a product, change a price, 86 an item): this
// function never makes them, it answers `proposals` and the Back Office screen shows Confirm and
// makes the change through its own menu code, as the person.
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
import { aiCallerTools, type Venue, type Caller } from '../_shared/aiCaller.ts';
import {
  resolvePeriod, comparePeriod, chunkDays, sumTrading, combineByCurrency, salesPeriodResult, compareResult,
  venueToday, weekdayName, countedChecks, detailView, summariseNow,
  stripForLevel, toolsFor, pickVenues, buildSystemPrompt, cleanMessages, runAgent, moneyText,
  DETAIL_CHECK_COLS, MAX_DETAIL_DAYS, MAX_DETAIL_ROWS, TOO_MANY_WORDS, ASSISTANT_MODEL, ASSISTANT_MAX_TOKENS,
} from '../_shared/aiAssistantCore.js';
import { deviceHealth, STUCK_WINDOW_MS } from '../_shared/deviceDoctor.js';
import {
  menuView, stockView, orderQueueView, recentOrdersView, activityView, waitlistView, searchSops,
  venueTools, proposeTools, proposalFor, venueToolPromptLines, ACTIVITY_MAX_HOURS,
} from '../_shared/aiVenueTools.js';
import { itemsForLevel } from '../_shared/aiActions.js';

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


// ── who is asking ────────────────────────────────────────────────────────────────────────────
// 5.12.225: the rule lives in _shared/aiCaller.ts (ai-actions and ai-morning-brief use it too).
const { whoIsAsking, readVenues } = aiCallerTools({ ops, platform, serviceRole: SERVICE_ROLE });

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

// 5.12.226: printers, screens and the network at one venue (already fenced by pickVenues). Read only.
async function deviceHealthFor(id: string, timeZone: string, level: string) {
  const nowMs = Date.now();
  const [pr, hl, jb, hb, st, pd] = await Promise.all([
    ops.from('printers').select('id, name, connection, ip, port').eq('location_id', id).order('id').limit(100),
    ops.from('printer_health').select('printer_id, status, last_success_at, last_error_at, last_error').eq('location_id', id).limit(100),
    ops.from('print_jobs').select('id, printer_id, job_type, status, attempts, max_attempts, created_at, printed_at, dismissed_at, error_message, error')
      .eq('location_id', id).in('status', ['failed_permanent', 'failed']).gte('created_at', new Date(nowMs - STUCK_WINDOW_MS).toISOString()).is('dismissed_at', null).limit(500),
    ops.from('device_heartbeats').select('device_id, device_name, role, last_seen, version').eq('location_id', id).gte('last_seen', new Date(nowMs - 86400000).toISOString()).limit(100),
    ops.from('device_doctor_state').select('network_checked_at, unifi_error, summary').eq('location_id', id).maybeSingle(),
    ops.from('ai_actions').select('kind, title, why, payload').eq('location_id', id).eq('agent', 'device_doctor').eq('status', 'pending').limit(10),
  ]);
  if (pr.error) throw new Error(pr.error.message);
  return deviceHealth({
    printers: pr.data ?? [], health: hl.data ?? [], jobs: jb.data ?? [], heartbeats: hb.data ?? [],
    state: st.error ? null : st.data ?? null, pending: pd.error ? [] : itemsForLevel(pd.data, level), nowMs, timeZone,
  });
}

// 5.12.256: every row of a venue read, 1000 a page (PostgREST answers at most 1000 rows a call).
async function allRows(build: (from: number, to: number) => any, cap = 10000): Promise<any[]> {
  const rows: any[] = [];
  for (let from = 0; from < cap; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  return rows;
}
const softRows = async (q: any): Promise<any[]> => { const { data, error } = await q; if (error) { console.error('[ai-assistant] read', error.message); return []; } return data ?? []; };

// The menu of one venue with its 86 marks and daily counts. `full`: with prices, allergens and groups.
async function menuFor(id: string, full: boolean) {
  const cols = full ? 'id, name, menu_name, description, type, cat, cats, parent_id, pricing, allergens, assigned_modifier_groups, archived' : 'id, name, menu_name, type, parent_id, archived';
  const [items, categories, groups, eightySix, stock] = await Promise.all([
    allRows((a, b) => ops.from('menu_items').select(cols).eq('location_id', id).order('id').range(a, b)),
    full ? softRows(ops.from('menu_categories').select('id, label, parent_id, sort_order, is_special').eq('location_id', id).limit(1000)) : Promise.resolve([]),
    full ? softRows(ops.from('modifier_groups').select('id, name').eq('location_id', id).limit(1000)) : Promise.resolve([]),
    softRows(ops.from('eighty_six').select('item_id, created_at').eq('location_id', id).limit(1000)),
    softRows(ops.from('stock_levels').select('item_id, par, remaining').eq('location_id', id).limit(1000)),
  ]);
  return { items, categories, groups, eightySix, stock };
}

// ── the tools ────────────────────────────────────────────────────────────────────────────────

function toolRunner(caller: Caller, venues: Record<string, Venue>, focusId: string | null, read: Set<string>, proposals: { name: string; input: unknown }[] | null) {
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

        case 'get_device_health': {
          const pick = pickVenues(input?.venue, caller.allowed, { allowAll: false, defaultId: focusId, names });
          if (!pick.ok) return { error: pick.error };
          const id = pick.ids[0];
          read.add(id);
          try {
            return { venue: venues[id].name, ...await deviceHealthFor(id, venues[id].clock.timeZone, caller.level) };
          } catch (e) {
            console.error('[ai-assistant] device health', id, (e as Error)?.message);
            return { error: 'The printers and devices could not be read just now. Try again in a moment.' };
          }
        }

        // ── 5.12.256: the venue tools (one venue each, checked against the caller's list first) ──
        case 'get_menu': case 'get_stock_status': case 'get_order_queue': case 'get_recent_orders':
        case 'search_activity': case 'get_waitlist': case 'search_sops': {
          const pick = pickVenues(input?.venue, caller.allowed, { allowAll: false, defaultId: focusId, names });
          if (!pick.ok) return { error: pick.error };
          const id = pick.ids[0]; const v = venues[id];
          const ctx = { clock: v.clock, currency: v.currency, nowMs: Date.now() };
          read.add(id);
          try {
            if (name === 'get_menu') return { venue: v.name, ...menuView(String(input?.view || 'overview'), await menuFor(id, true), { query: input?.query || '', currency: v.currency }) };
            if (name === 'get_stock_status') return { venue: v.name, ...stockView(await menuFor(id, false), { query: input?.item_name || '', ...ctx }) };
            if (name === 'get_order_queue') {
              const rows = await softRows(ops.from('order_queue').select('ref, source, type, status, total, customer, created_at').eq('location_id', id)
                .gte('created_at', new Date(ctx.nowMs - 12 * 3600000).toISOString()).order('created_at', { ascending: false }).limit(200));
              return { venue: v.name, ...orderQueueView(rows, ctx) };
            }
            if (name === 'get_recent_orders') {
              const n = Math.max(1, Math.min(Number(input?.limit) || 10, 50));
              const { data, error } = await ops.from('closed_checks').select('id, total, covers, method, server, tip, closed_at, voided').eq('location_id', id).order('closed_at', { ascending: false }).limit(n);
              if (error) throw new Error(error.message);
              const rows = (data ?? []).filter((r: any) => v.demo || !(typeof r.id === 'string' && r.id.startsWith('demo-')));
              return { venue: v.name, ...recentOrdersView(rows, ctx) };
            }
            if (name === 'search_activity') {
              const hours = Math.min(Math.max(Number(input?.hours_back) || 24, 1), ACTIVITY_MAX_HOURS);
              let q = ops.from('activity_events').select('kind, severity, title, body, actor_name, created_at').eq('location_id', id)
                .gte('created_at', new Date(ctx.nowMs - hours * 3600000).toISOString()).order('created_at', { ascending: false }).limit(200);
              if (typeof input?.kind === 'string' && /^[a-z_.-]{1,40}$/i.test(input.kind)) q = q.eq('kind', input.kind);
              const { data, error } = await q;
              if (error) throw new Error(error.message);
              return { venue: v.name, hours_back: hours, ...activityView(data ?? [], { query: input?.query || '', ...ctx }) };
            }
            if (name === 'get_waitlist') {
              const { data, error } = await ops.from('waitlist_entries').select('party_name, customer, party_size, quoted_wait_min, status, added_at, created_at').eq('location_id', id)
                .gte('created_at', new Date(ctx.nowMs - 24 * 3600000).toISOString()).order('created_at', { ascending: true }).limit(200);
              if (error) throw new Error(error.message);
              return { venue: v.name, ...waitlistView(data ?? [], ctx) };
            }
            // search_sops
            const { data, error } = await ops.from('ops_documents').select('id, title, category, sop_text').eq('location_id', id).eq('is_sop', true).is('archived_at', null)
              .order('created_at', { ascending: false }).limit(200);
            if (error) throw new Error(error.message);
            return { venue: v.name, ...searchSops((data ?? []).map((r: any) => ({ id: r.id, title: r.title, category: r.category, text: r.sop_text || '' })), input?.query || '') };
          } catch (e) {
            console.error('[ai-assistant]', name, id, (e as Error)?.message);
            return { error: 'That could not be read just now. Try again in a moment.' };
          }
        }

        // ── 5.12.256: changes are only ever PROPOSED: the Back Office screen asks and makes them ──
        case 'add_menu_item': case 'update_item_price': case 'eighty_six_item': {
          if (!proposals || !focusId) return { error: 'Changes can only be made from Back Office. Say they can do this in Back Office.' };
          if (proposals.length >= 3) return { error: 'Three changes are waiting for a Confirm already. Ask the person to confirm those first.' };
          const p = proposalFor(name, input || {});
          if (!p.ok) return { error: p.error };
          proposals.push(p.proposal);
          return { venue: venues[focusId].name, ...p.said };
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
    // 5.12.256: Back Office says so (surface 'office'); only a Back Office LOGIN with a venue open may propose changes.
    const office = body?.surface === 'office' && caller.kind === 'office';
    const mayPropose = office && !!focusId && focusId === loc;
    const system = buildSystemPrompt({
      venues: caller.allowed.map((id) => ({ id, name: venues[id].name, currency: venues[id].currency, today: venueToday(venues[id].clock, nowMs) })),
      level: caller.level, who: caller.who, focusId, office, mayPropose,
      extraLines: venueToolPromptLines({ office, mayPropose }),
    });
    const base = toolsFor(caller.level);
    const tools = base.length ? [...base, ...venueTools(), ...(mayPropose ? proposeTools() : [])] : base;
    const proposals: { name: string; input: unknown }[] | null = mayPropose ? [] : null;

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
      call, runTool: toolRunner(caller, venues, focusId, read, proposals), system, tools, messages: msgs.messages,
      model: ASSISTANT_MODEL, maxTokens: ASSISTANT_MAX_TOKENS,
    });
    if (!answer.ok) return json({ error: answer.error, ...(answer.code ? { code: answer.code } : {}) }, answer.status);
    return json({ reply: answer.reply, tools_used: answer.tools_used, venue_ids_read: [...read], ...(proposals?.length ? { proposals } : {}) });
  } catch (e) {
    console.error('[ai-assistant]', (e as Error)?.message);
    return json({ error: 'The assistant could not answer just now. Try again in a moment.' }, 500);
  }
});
