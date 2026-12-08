// supabase/functions/ai-ops-agents/index.ts (5.12.236, AI Manager release 4: Stock, Customers, Cards and cash)
//
//   POST { action: 'cron' }   pg_cron job 'ai-ops-agents' every 15 minutes, header x-cron-key (vault
//                             secret ai_ops_cron_key, checked by public.ai_ops_cron_ok), or the
//                             service role. Nobody else.
//     200 { ok, venues, proposed }
//
// Three agents, every one only writes notes (ai_actions kind 'note') by the rules in
// _shared/opsAgents.js:
//   stock_watch    price rises on supplier invoices, waste well above the usual week
//   customer_care  bad reviews with no reply, big bookings today or tomorrow
//   cards_cash     card payments taken but not on a check, readers failing, cash ups not done
// It never writes to a stock, review, booking or payment table. No AI call, no cost.
// Demo venues, companies with AI off (ai_settings.enabled = false) and companies that turned an
// agent off (ai_agent_settings <agent> = off) are left out of that agent.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { CRON_KEY_HEADER, isServiceRoleBearer } from '../_shared/cronKey.js';
import { aiCallerTools } from '../_shared/aiCaller.ts';
import { venueClockParts } from '../_shared/bookingGuest.js';
import {
  STOCK_AGENT, CUSTOMER_AGENT, MONEY_AGENT, OPS_AGENTS, opsLevelOf,
  stockFindings, customerFindings, moneyFindings,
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

    let proposed = 0;
    for (const id of ids) {
      const v = (venues as any)[id];
      const tz = v?.clock?.timeZone || 'Europe/London';
      const currency = String(v?.currency || 'GBP').toUpperCase();
      const us = currency === 'USD';
      const today = venueClockParts(tz, nowMs).ymd;
      const runs: Array<[string, any[]]> = [];
      if (on(id, STOCK_AGENT)) runs.push([STOCK_AGENT, stockFindings({ lines: g.lines[id] || [], earlier: (g.earlier[id] || []), invoices: inv, waste: g.waste[id] || [], nowMs, currency, today })]);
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
