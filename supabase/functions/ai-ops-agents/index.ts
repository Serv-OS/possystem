// supabase/functions/ai-ops-agents/index.ts (5.12.236, AI Manager release 4: Stock, Customers, Cards and cash)
//
//   POST { action: 'cron' }   pg_cron job 'ai-ops-agents' every 15 minutes, header x-cron-key (vault
//                             secret ai_ops_cron_key, checked by public.ai_ops_cron_ok), or the
//                             service role. Nobody else.
//     200 { ok, venues, proposed }
//
// Three agents, every one only writes notes (ai_actions kind 'note') by the rules in
// _shared/opsAgents.js:
//   stock_watch    price rises on supplier invoices, waste well above the usual week, made items
//                  that run out today or tomorrow (5.12.296: one note a site a day, from the prep plan)
//   customer_care  bad reviews with no reply, big bookings today or tomorrow
//   cards_cash     card payments taken but not on a check, readers failing, cash ups not done
// It never writes to a stock, review, booking or payment table. No AI call, no cost.
// Demo venues, companies with AI off (ai_settings.enabled = false) and companies that turned an
// agent off (ai_agent_settings <agent> = off) are left out of that agent.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { CRON_KEY_HEADER, isServiceRoleBearer } from '../_shared/cronKey.js';
import { aiCallerTools } from '../_shared/aiCaller.ts';
import { venueClockParts, addDaysISO } from '../_shared/bookingGuest.js';
import {
  STOCK_AGENT, CUSTOMER_AGENT, MONEY_AGENT, OPS_AGENTS, opsLevelOf, soldOutFindings, stillOutFinding, quietDayFinding, QUIET_FROM_HOUR, QUIET_TO_HOUR,
  stockFindings, customerFindings, moneyFindings, runOutFinding, RUNOUT_FROM_MIN, RUNOUT_BATCH, runOutBatchFault,
} from '../_shared/opsAgents.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const ops = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
const platform = createClient(Deno.env.get('PLATFORM_SUPABASE_URL') ?? '', Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });
const { readVenues } = aiCallerTools({ ops, platform, serviceRole: SERVICE_ROLE });

const DAY = 86400000;
const iso = (t: number) => new Date(t).toISOString();
// Every row of a read, 1000 at a time (PostgREST answers at most 1000 rows a call), up to 20000.
async function readAll(build: (from: number, to: number) => any, what: string): Promise<any[]> {
  const rows: any[] = [];
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await build(from, from + 999);
    if (error) { console.error('[ai-ops-agents] read', what, error.message); return rows; }
    rows.push(...(data ?? []));
    if ((data ?? []).length < 1000) break;
  }
  return rows;
}
const groupBy = (rows: any[], key = 'location_id') => { const m: Record<string, any[]> = {}; for (const r of rows ?? []) (m[String(r[key])] ||= []).push(r); return m; };
const safe = async (p: PromiseLike<any>, what: string) => {
  const { data, error } = await p;
  if (error) { console.error('[ai-ops-agents] read', what, error.message); return []; }
  return data ?? [];
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
  if (body?.action !== 'cron') return json({ error: 'unknown action' }, 400);

  if (!isServiceRoleBearer(req.headers.get('Authorization'), SERVICE_ROLE)) {
    const key = String(req.headers.get(CRON_KEY_HEADER) ?? '').trim();
    if (!key) return json({ error: 'not authorised' }, 401);
    const { data: okKey, error } = await ops.rpc('ai_ops_cron_ok', { p_key: key });
    if (error || okKey !== true) return json({ error: 'not authorised' }, 403);
  }

  try {
    const nowMs = Date.now();
    const [{ data: locs, error: locErr }, { data: offOrgs }, { data: agentRows }] = await Promise.all([
      ops.from('locations').select('id, org_id, is_demo').limit(5000),
      ops.from('ai_settings').select('org_id').eq('enabled', false),
      ops.from('ai_agent_settings').select('org_id, agent, autonomy').in('agent', OPS_AGENTS as unknown as string[]),
    ]);
    if (locErr) throw new Error(locErr.message);
    const aiOff = new Set((offOrgs ?? []).map((r: any) => String(r.org_id)));
    const agentOff = new Set((agentRows ?? []).filter((r: any) => opsLevelOf(r.autonomy) === 'off').map((r: any) => `${r.org_id}|${r.agent}`));
    const orgOf: Record<string, string> = {};
    const ids = (locs ?? []).filter((l: any) => l.is_demo !== true && l.org_id && !aiOff.has(String(l.org_id))).map((l: any) => { orgOf[l.id] = String(l.org_id); return String(l.id); });
    if (!ids.length) return json({ ok: true, venues: 0, proposed: 0 });
    const on = (id: string, agent: string) => !agentOff.has(`${orgOf[id]}|${agent}`);

    const [lines, waste, reviews, bookings, jobs, terminals, drawers, recent, venues] = await Promise.all([
      safe(ops.from('supplier_invoice_lines').select('location_id, invoice_id, matched_item_id, description, unit, unit_price, created_at')
        .in('location_id', ids).gte('created_at', iso(nowMs - 7 * DAY)).not('matched_item_id', 'is', null).limit(5000), 'invoice lines'),
      safe(ops.from('waste_events').select('location_id, item_name, cost_value, occurred_at')
        .in('location_id', ids).gte('occurred_at', iso(nowMs - 35 * DAY)).limit(10000), 'waste'),
      safe(ops.from('review_feedback').select('id, location_id, customer_name, rating, comment, status, created_at, source_platform')
        .in('location_id', ids).lte('rating', 3).gte('created_at', iso(nowMs - 7 * DAY)).limit(2000), 'reviews'),
      safe(ops.from('bookings').select('id, location_id, booking_date, start_time, covers, status, customer')
        .in('location_id', ids).in('status', ['confirmed', 'prepaid']).gte('covers', 8)
        .gte('booking_date', iso(nowMs - DAY).slice(0, 10)).lte('booking_date', iso(nowMs + 2 * DAY).slice(0, 10)).limit(2000), 'bookings'),
      safe(ops.from('terminal_jobs').select('id, location_id, target_terminal_id, status, decline_reason, charge_minor, currency, created_at, charged_at, closed_check_id, needs_human, training, simulated')
        .in('location_id', ids).gte('created_at', iso(nowMs - DAY)).in('status', ['approved', 'declined', 'expired']).limit(5000), 'card jobs'),
      safe(ops.from('terminal_devices').select('id, location_id, label, serial_number, adyen_terminal_id').in('location_id', ids).limit(2000), 'readers'),
      safe(ops.from('drawer_sessions').select('id, location_id, drawer_id, cash_in_at, status')
        .in('location_id', ids).eq('status', 'open').gte('cash_in_at', iso(nowMs - 3 * DAY)).limit(2000), 'drawers'),
      safe(ops.from('ai_actions').select('location_id, agent, target_key').in('location_id', ids).in('agent', OPS_AGENTS as unknown as string[])
        .gte('created_at', iso(nowMs - 8 * DAY)).limit(10000), 'asked'),
      readVenues(ids),
    ]);

    // Second reads that need the first: earlier prices, supplier names, review replies, drawer names.
    const invoiceIds = [...new Set(lines.map((l: any) => l.invoice_id).filter(Boolean))];
    const itemIds = [...new Set(lines.map((l: any) => l.matched_item_id).filter(Boolean))];
    const [invoices, earlier, replies, drawerRows] = await Promise.all([
      invoiceIds.length ? safe(ops.from('supplier_invoices').select('id, supplier_id, invoice_number, invoice_date').in('id', invoiceIds.slice(0, 1000)), 'invoices') : [],
      itemIds.length ? safe(ops.from('supplier_invoice_lines').select('location_id, invoice_id, matched_item_id, unit, unit_price, created_at')
        .in('matched_item_id', itemIds.slice(0, 1000)).gte('created_at', iso(nowMs - 180 * DAY)).lt('created_at', iso(nowMs - 7 * DAY)).order('created_at', { ascending: false }).limit(5000), 'earlier prices') : [],
      reviews.length ? safe(ops.from('review_replies').select('feedback_id, status').in('feedback_id', reviews.map((r: any) => r.id)), 'replies') : [],
      drawers.length ? safe(ops.from('cash_drawers').select('id, name').in('id', [...new Set(drawers.map((d: any) => d.drawer_id))]), 'drawer names') : [],
    ]);
    const supplierIds = [...new Set(invoices.map((i: any) => i.supplier_id).filter(Boolean))];
    const suppliers = supplierIds.length ? await safe(ops.from('suppliers').select('id, name').in('id', supplierIds), 'suppliers') : [];
    const supName = Object.fromEntries(suppliers.map((s: any) => [s.id, s.name]));
    const inv = invoices.map((i: any) => ({ ...i, supplier_name: supName[i.supplier_id] || null }));
    const drawerNames = Object.fromEntries(drawerRows.map((d: any) => [d.id, d.name]));

    const g = { lines: groupBy(lines), earlier: groupBy(earlier), waste: groupBy(waste), reviews: groupBy(reviews), bookings: groupBy(bookings),
      jobs: groupBy(jobs.filter((j: any) => j.training !== true && j.simulated !== true)), terminals: groupBy(terminals), drawers: groupBy(drawers) };
    const asked = new Set(recent.map((r: any) => `${r.location_id}|${r.agent}|${r.target_key}`));

    // ── 5.12.255: sold out everywhere (Stock). 86 marks at every site, then the menu rows they point
    //    at, then every site's rows for the same product (Multi site menu link, else the name). ──
    const soldOut: Record<string, any[]> = {};
    {
      const marks = await readAll((a, b) => ops.from('eighty_six').select('location_id, item_id, created_at').in('location_id', ids).order('id').range(a, b), '86 marks');
      const markedIds = [...new Set(marks.map((m: any) => String(m.item_id)))];
      const markedRows: any[] = [];
      for (let i = 0; i < markedIds.length; i += 300) {
        markedRows.push(...await readAll((a, b) => ops.from('menu_items').select('id, location_id, name, menu_name, master_id, archived, type')
          .in('id', markedIds.slice(i, i + 300)).in('location_id', ids).order('id').range(a, b), 'marked items'));
      }
      const masters = [...new Set(markedRows.map((r: any) => r.master_id).filter(Boolean))];
      const names = [...new Set(markedRows.filter((r: any) => !r.master_id).map((r: any) => r.name).filter(Boolean))];
      const sellers: any[] = [];
      for (let i = 0; i < masters.length; i += 200) sellers.push(...await readAll((a, b) => ops.from('menu_items').select('id, location_id, name, menu_name, master_id, archived, type')
        .in('master_id', masters.slice(i, i + 200)).in('location_id', ids).order('id').range(a, b), 'same products'));
      for (let i = 0; i < names.length; i += 100) sellers.push(...await readAll((a, b) => ops.from('menu_items').select('id, location_id, name, menu_name, master_id, archived, type')
        .in('name', names.slice(i, i + 100)).in('location_id', ids).order('id').range(a, b), 'same names'));
      const items = [...new Map([...markedRows, ...sellers].map((r: any) => [`${r.location_id}|${r.id}`, r])).values()];
      const byOrg = groupBy(ids.map((id) => ({ id, org: orgOf[id] })), 'org');
      for (const [org, sites] of Object.entries(byOrg)) {
        const siteIds = new Set(sites.map((x: any) => x.id));
        if (siteIds.size < 2) {
          // 5.12.318: one site has no other to compare with: what is still sold out from before today
          const only = [...siteIds][0] as string;
          const f = only ? stillOutFinding({
            items: items.filter((r: any) => String(r.location_id) === String(only)), eightySix: marks.filter((m: any) => String(m.location_id) === String(only)),
            nowMs, today: venueClockParts((venues as any)[only]?.clock?.timeZone || 'Europe/London', nowMs).ymd,
          }) : null;
          if (f) soldOut[only] = [f];
          continue;
        }
        const found = soldOutFindings({
          sites: sites.map((x: any) => ({ id: x.id, name: (venues as any)[x.id]?.name || 'a site' })),
          items: items.filter((r: any) => siteIds.has(String(r.location_id))),
          eightySix: marks.filter((m: any) => siteIds.has(String(m.location_id))), nowMs,
        });
        for (const [site, list] of Object.entries(found)) soldOut[site] = list;
      }
    }

    // ── 5.12.255: quiet day offers (Customers). Only venues between 11:00 and 18:00 on their own
    //    clock that were not asked about tomorrow yet; their last 28 business days from the
    //    database's day sums (report_day_sums), tomorrow's bookings read here. ──
    const quiet: Record<string, any> = {};
    {
      const due = ids.filter((id) => {
        if (!on(id, CUSTOMER_AGENT)) return false;
        const tz = (venues as any)[id]?.clock?.timeZone || 'Europe/London';
        const p = venueClockParts(tz, nowMs);
        const h = Math.floor(p.min / 60);
        return h >= QUIET_FROM_HOUR && h < QUIET_TO_HOUR && !recent.some((r: any) => r.location_id === id && r.target_key === `quiet:${addDaysISO(p.ymd, 1)}`);
      });
      for (let i = 0; i < due.length; i += 1) {
        const chunk = due.slice(i, i + 1);
        const p_clocks = Object.fromEntries(chunk.map((id) => {
          const c = (venues as any)[id]?.clock || {};
          return [id, { tz: c.timeZone || 'Europe/London', day_start: String(c.dayStart || '00:00').slice(0, 5) }];
        }));
        const { data: sums, error } = await ops.rpc('report_day_sums', { p_location_ids: chunk, p_from: iso(nowMs - 30 * DAY).slice(0, 10), p_to: iso(nowMs).slice(0, 10), p_clocks });
        if (error) { console.error('[ai-ops-agents] day sums', error.message); continue; }
        const tomorrowBookings = await safe(ops.from('bookings').select('location_id, booking_date, covers, status').in('location_id', chunk)
          .gte('booking_date', iso(nowMs).slice(0, 10)).lte('booking_date', iso(nowMs + 2 * DAY).slice(0, 10)).limit(5000), 'tomorrow bookings');
        const sumsBy = groupBy(sums ?? []), bookBy = groupBy(tomorrowBookings);
        for (const id of chunk) {
          const f = quietDayFinding({ days: sumsBy[id] || [], bookings: bookBy[id] || [], nowMs, timeZone: (venues as any)[id]?.clock?.timeZone || 'Europe/London' });
          if (f) quiet[id] = f;
        }
      }
    }

    // ── 5.12.296: made items that run out (Stock). One note a site a day, from the prep plan
    //    (stock_prep_runouts, 20270124a). Asked once an hour, from 05:00 at the venue, and not again
    //    once today's note exists. A database without the function logs it and carries on. ──
    const runOut: Record<string, any[]> = {};
    if (new Date(nowMs).getUTCMinutes() < 15) {
      const due = ids.filter((id) => {
        if (!on(id, STOCK_AGENT)) return false;
        const clock = venueClockParts((venues as any)[id]?.clock?.timeZone || 'Europe/London', nowMs);
        return clock.min >= RUNOUT_FROM_MIN && !asked.has(`${id}|${STOCK_AGENT}|runout:${clock.ymd}`);
      });
      for (let i = 0; i < due.length; i += RUNOUT_BATCH) {
        const { data, error } = await ops.rpc('stock_prep_runouts', { p_locs: due.slice(i, i + RUNOUT_BATCH) });
        if (error) {
          console.error('[ai-ops-agents] run outs', error.message);
          // no such function yet: stop asking; any other fault (a slow call): only these sites miss this hour
          if (runOutBatchFault(error) === 'stop') break;
          continue;
        }
        for (const [site, ans] of Object.entries((data ?? {}) as Record<string, any>)) {
          if (ans?.error) { console.error('[ai-ops-agents] run outs', site, ans.error); continue; }
          const f = runOutFinding({ rows: ans?.rows || [], businessDay: ans?.business_day, nowMs });
          if (f) runOut[site] = [f];
        }
      }
    }

    let proposed = 0;
    for (const id of ids) {
      const v = (venues as any)[id];
      const tz = v?.clock?.timeZone || 'Europe/London';
      const currency = String(v?.currency || 'GBP').toUpperCase();
      const us = currency === 'USD';
      const today = venueClockParts(tz, nowMs).ymd;
      const runs: Array<[string, any[]]> = [];
      if (on(id, STOCK_AGENT)) runs.push([STOCK_AGENT, stockFindings({ lines: g.lines[id] || [], earlier: (g.earlier[id] || []), invoices: inv, waste: g.waste[id] || [], nowMs, currency, today })]);
      if (on(id, STOCK_AGENT) && soldOut[id]?.length) runs.push([STOCK_AGENT, soldOut[id]]);
      if (on(id, STOCK_AGENT) && runOut[id]?.length) runs.push([STOCK_AGENT, runOut[id]]);
      if (on(id, CUSTOMER_AGENT) && quiet[id]) runs.push([CUSTOMER_AGENT, [quiet[id]]]);
      if (on(id, CUSTOMER_AGENT)) runs.push([CUSTOMER_AGENT, customerFindings({ reviews: g.reviews[id] || [], replies, bookings: g.bookings[id] || [], nowMs, timeZone: tz, us })]);
      if (on(id, MONEY_AGENT)) runs.push([MONEY_AGENT, moneyFindings({ jobs: g.jobs[id] || [], terminals: g.terminals[id] || [], drawers: g.drawers[id] || [], drawerNames, nowMs, timeZone: tz, us })]);
      for (const [agent, findings] of runs) {
        for (const f of findings) {
          if (asked.has(`${id}|${agent}|${f.target_key}`)) continue;
          const { error } = await ops.from('ai_actions').insert({
            org_id: orgOf[id], location_id: id, agent, kind: f.kind, target_key: f.target_key,
            title: f.title, why: f.why, payload: f.payload, status: 'pending', expires_at: f.expires_at,
          });
          if (!error) { proposed += 1; asked.add(`${id}|${agent}|${f.target_key}`); }
          else if (String((error as any).code) !== '23505') console.error('[ai-ops-agents] item', id, agent, error.message);
        }
      }
    }
    return json({ ok: true, venues: ids.length, proposed });
  } catch (e) {
    console.error('[ai-ops-agents]', (e as Error)?.message);
    return json({ ok: false, error: 'The AI agents could not run just now.' }, 500);
  }
});
