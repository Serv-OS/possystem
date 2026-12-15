/**
 * Serv OS — AI Tool Executor
 * Runs tool calls returned by the AI, reading data from Supabase.
 * Write tools return a "pending" action — the user must confirm before execution.
 */

import { propose86, confirm86 } from './ai86.js';
import { supabase, getLocationId } from './supabase';
import { money, getActiveCurrencyCode } from './currency.js';
import { localeDateString, localeTimeString, localeString, zoneOr } from './venueDates';
import { venueDayStart, venueHour, hourLabel } from './aiClock.js';
import { fetchSops } from './ops/documents';
import { searchSops, SOP_WORDS } from './ops/sopRules';
import { comboPosOnly, comboNotHereWords } from './combo.js';
import { findNameClash, nameTakenWords } from './menuRules.js';
import { resolvePeriod, comparePeriod, chunkDays, sumTrading, periodBreakdown, pctChange, asksForPeriod, normCheck } from './aiPeriod.js';
import { getLocationConfig } from './locationTime';
import { fetchClosedChecksRange } from './db';

// 5.12.57 (batch 8): the assistant reads times on the VENUE's clock and in its words ('2:05 PM' at a
// US venue), never the till's own clock; with no zone yet it says it does not know rather than guess.
const onVenue = (opts) => (zoneOr() ? { ...opts, timeZone: zoneOr() } : null);
const venueTimeOf = (t) => { const o = onVenue({ hour: '2-digit', minute: '2-digit' }); return o ? localeTimeString(new Date(t), o) : null; };
const venueWhenOf = (t) => { const o = onVenue({ hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' }); return o ? localeString(new Date(t), o) : null; };
// 5.12.60 (batch 8 tail): "today" starts at the VENUE's midnight and hour buckets are the venue's
// hours (lib/aiClock.js); with no zone known both read the laptop's clock exactly as before.
const dayStart = () => venueDayStart(zoneOr());
const hourOf = (ts) => venueHour(ts, zoneOr());
const hourText = (h) => hourLabel(h, getActiveCurrencyCode());

// 5.12.223 (AI Wave 1, Peter 7 Dec 2026: "you told me to ask yesterday and it cant do that"):
// every sales tool takes a period ("yesterday", "last_month", "this_year") or dates. No period is
// today, read exactly as before. A period is read over the VENUE's business days (lib/aiPeriod.js)
// with the paged loader the reports use (db.js fetchClosedChecksRange), so a busy week is never cut
// at 1,000 checks; too many checks for one read says so instead of answering with part of them.
const venueConfig = async () => { try { return (await getLocationConfig()) || {}; } catch { return {}; } };

async function checksFor(toolInput, locationId, storeState, cols) {
  if (!asksForPeriod(toolInput)) {
    const sod = dayStart();
    let rows = [];
    if (locationId && supabase) {
      const { data } = await supabase.from('closed_checks')
        .select(cols).eq('location_id', locationId)
        .gte('closed_at', sod.toISOString()).order('closed_at', { ascending: false });
      rows = data || [];
    } else {
      rows = (storeState.closedChecks || []).filter(c => c.closedAt && new Date(c.closedAt) >= sod);
    }
    return { checks: rows.map(normCheck), label: 'today', range: null };
  }
  const range = resolvePeriod(toolInput, await venueConfig());
  if (!range.ok) return { error: range.error };
  if (!locationId) return { error: 'No venue is selected, so past sales cannot be read.' };
  const r = await fetchClosedChecksRange(locationId, range.from, range.to);
  if (r?.tooMany) return { error: `There are too many sales in ${range.label} to read one by one. Ask for a month or less, or use get_sales_for_period for the totals of a longer period.` };
  if (r?.error || !r?.data) return { error: `Sales for ${range.label} could not be read just now. Try again in a moment.` };
  return { checks: r.data.map(normCheck), label: range.label, range };
}

/** The venue's business day today ('YYYY-MM-DD'), for the assistant's prompt; null when unknown. */
export async function venueTodayForAi() {
  try { const r = resolvePeriod({ period: 'today' }, await venueConfig()); return r.ok ? r.today : null; } catch { return null; }
}

const periodOf = (got) => (got.range ? { period: got.label, from: got.range.fromDay, to: got.range.toDay } : { period: 'today' });

// The P&L figures for a range (trading-report, the Daily trading report's own numbers), read in
// pieces of 120 days, the most one call answers.
async function tradingFor(range, locationId) {
  // The pieces go out together (a year is 3); any piece failing fails the answer, never a part total.
  const answers = await Promise.all(chunkDays(range.fromDay, range.toDay, 120).map(([from, to]) =>
    supabase.functions.invoke('trading-report', { body: { action: 'get', ops_location_id: locationId, from, to } })
      .catch((error) => ({ error }))));
  const bad = answers.find((a) => a?.error || !a?.data?.ok);
  if (bad) return { error: bad?.data?.error || 'The sales report could not be read just now. Try again in a moment.' };
  const parts = answers.map((a) => a.data);
  return { totals: sumTrading(parts), demo: parts.some((p) => p.demo_left_out) };
}

// Tools that require user confirmation before executing
export const WRITE_TOOLS = new Set(['add_menu_item', 'update_item_price', 'eighty_six_item', 'add_to_order', 'remove_from_order', 'apply_order_discount']);

/**
 * Execute a tool call from the AI.
 * Returns { result, pendingAction? }
 * If pendingAction is set, show it to the user for confirmation before calling executePendingAction().
 */
export async function executeTool(toolName, toolInput, storeState = {}) {
  const locationId = await getLocationId();

  switch (toolName) {

    case 'get_sales_summary': {
      // Money taken (check totals, with tips and service), for today or any period.
      const got = await checksFor(toolInput, locationId, storeState, '*');
      if (got.error) return { result: { error: got.error } };
      const norm = got.checks;
      const revenue = norm.reduce((s, c) => s + c.total, 0);
      const covers  = norm.reduce((s, c) => s + c.covers, 0);
      const tips    = norm.reduce((s, c) => s + c.tip, 0);
      const card    = norm.filter(c => c.method === 'card').reduce((s, c) => s + c.total, 0);
      const cash    = norm.filter(c => c.method === 'cash').reduce((s, c) => s + c.total, 0);
      const avg     = norm.length ? revenue / norm.length : 0;
      return {
        result: {
          ...periodOf(got),
          checks: norm.length,
          revenue: `${money(revenue)}`,
          covers,
          average_check: `${money(avg)}`,
          tips: `${money(tips)}`,
          card: `${money(card)}`,
          cash: `${money(cash)}`,
        },
      };
    }

    case 'get_sales_for_period': {
      // 5.12.223: the P&L view of any period, the Daily trading report's own figures: net sales
      // (after discounts and refunds, before VAT, tips and service), labour, profit, best and worst
      // day, and optionally the same against the period before or the same period last year.
      const config = await venueConfig();
      const range = resolvePeriod(toolInput, config);
      if (!range.ok) return { result: { error: range.error } };
      if (!locationId || !supabase) return { result: { error: 'No venue is selected, so the sales report cannot be read.' } };
      const now = await tradingFor(range, locationId);
      if (now.error) return { result: { error: now.error } };
      const t = now.totals;
      const out = {
        period: range.label, from: range.fromDay, to: range.toDay, days: range.days,
        net_sales: money(t.net_sales), gross_sales: money(t.gross_sales), vat: money(t.vat),
        refunds: money(t.refunds), refund_count: t.refund_count,
        labour_cost: money(t.labour), labour_pct_of_sales: t.labour_pct,
        gross_profit: money(t.gross_profit), operating_profit: money(t.operating_profit), waste: money(t.waste),
        trading_days: t.trading_days, average_day: money(t.average_day),
        best_day: t.best_day ? { date: t.best_day.date, net_sales: money(t.best_day.net_sales) } : null,
        worst_day: t.worst_day ? { date: t.worst_day.date, net_sales: money(t.worst_day.net_sales) } : null,
        breakdown: (() => { const b = periodBreakdown(t.rows); return { by: b.by, rows: b.rows.map((r) => ({ ...r, net_sales: money(r.net_sales), labour: money(r.labour) })) }; })(),
        note: 'Net sales are after discounts and refunds, before VAT, tips and service: the Daily trading report figure. Profit uses the venue cost settings in Daily trading.',
        ...(now.demo ? { demo_left_out: true } : {}),
      };
      if (toolInput.compare === 'previous_period' || toolInput.compare === 'same_period_last_year') {
        const cr = comparePeriod(range, toolInput.compare, config);
        const before = cr ? await tradingFor(cr, locationId) : { error: 'no dates' };
        if (before.error) out.compare = { error: 'The comparison period could not be read.' };
        else {
          const b = before.totals;
          out.compare = {
            period: cr.label, net_sales: money(b.net_sales), labour_cost: money(b.labour), labour_pct_of_sales: b.labour_pct,
            trading_days: b.trading_days,
            net_sales_change_pct: pctChange(t.net_sales, b.net_sales),
            labour_change_pct: pctChange(t.labour, b.labour),
          };
        }
      }
      return { result: out };
    }

    case 'get_top_items': {
      const limit = Math.min(toolInput.limit || 5, 10);
      const got = await checksFor(toolInput, locationId, storeState, 'items');
      if (got.error) return { result: { error: got.error } };
      const itemMap = {};
      got.checks.forEach(c => (c.items || []).forEach(i => {
        itemMap[i.name] = (itemMap[i.name] || { qty: 0, revenue: 0 });
        itemMap[i.name].qty     += (i.qty || 1);
        itemMap[i.name].revenue += (i.price || 0) * (i.qty || 1);
      }));
      const top = Object.entries(itemMap)
        .sort((a, b) => b[1].qty - a[1].qty)
        .slice(0, limit)
        .map(([name, data]) => ({ name, qty: data.qty, revenue: `${money(data.revenue)}` }));
      return { result: { ...periodOf(got), items: top } };
    }

    // "What is broken right now, and what do I do about it?"
    //
    // There is no error log in the POS, so this does not pretend to be one. It
    // reads the signals that genuinely mean something is wrong — a printer that
    // cannot be reached, an unacknowledged ops alert, an order that has sat in
    // the queue too long, items 86'd — and returns the CONCRETE detail needed
    // to act: which printer, which IP, how long, what the device actually said.
    //
    // The fix hints are deliberately mechanical (a EHOSTUNREACH is a network
    // route problem, not a paper problem). The model does the judging; this
    // tool must not guess, because a confident wrong diagnosis during service
    // is worse than none.
    case 'get_pos_health': {
      if (!supabase || !locationId) return { result: { error: 'Not connected' } };
      const now = Date.now();
      const mins = (t) => t ? Math.round((now - new Date(t).getTime()) / 60000) : null;
      // Minutes stop being readable within the hour. A printer that last worked
      // in April is "since 22 Apr", not "190784 min ago" — and the difference
      // decides whether this is a live service problem or decommissioned kit.
      const ago = (t) => {
        const m = mins(t);
        if (m == null) return null;
        if (m < 90) return `${m} min ago`;
        if (m < 60 * 36) return `${Math.round(m / 60)} hours ago`;
        const d = Math.round(m / 1440);
        return d < 14 ? `${d} days ago`
          : `${d} days ago (${localeDateString(new Date(t), onVenue({ day: 'numeric', month: 'short', year: 'numeric' }) || { day: 'numeric', month: 'short', year: 'numeric' })})`;
      };

      // 15 Oct 2026, Peter: "this must be a false error, we dont use a print agent locally". No
      // venue runs a LAN print agent: the till prints through its own bridge (lib/printPathWords.js),
      // so "no print agent" was raised at every venue and meant nothing. The honest printing signal
      // is a ticket that has WAITED too long: a print job still pending or claimed after 10 minutes
      // (the same rule as the overnight watchdog). An agent row is only read for the rare venue
      // that does run one, and only to say it has gone quiet.
      const [{ data: health }, { data: agents }, { data: stuck }, { data: alerts }, { data: queue }] = await Promise.all([
        supabase.from('printer_health').select('*').eq('location_id', locationId),
        supabase.from('printer_agents').select('*').eq('location_id', locationId),
        supabase.from('print_jobs').select('id, job_type, created_at, printer_ip')
          .eq('location_id', locationId).in('status', ['pending', 'claimed'])
          .lt('created_at', new Date(now - 10 * 60000).toISOString())
          .order('created_at', { ascending: true }).limit(50),
        supabase.from('ops_alerts').select('id, type, severity, title, body, status, created_at')
          .eq('location_id', locationId).neq('status', 'acknowledged')
          .order('created_at', { ascending: false }).limit(25),
        supabase.from('order_queue').select('id, status, created_at, channel')
          .eq('location_id', locationId).in('status', ['received', 'prep'])
          .order('created_at', { ascending: true }).limit(100),
      ]);

      const problems = [];

      for (const h of health || []) {
        if (h.status === 'online' && !(h.consecutive_failures > 0)) continue;
        const err = h.last_error || '';
        // Read the device's own words rather than inventing a cause.
        const hint = /EHOSTUNREACH|No route to host/i.test(err) ? 'The printer is not reachable on the network. Check it is powered on and on the same network, and that its IP has not changed.'
          : /ECONNREFUSED/i.test(err) ? 'The printer answered but refused the connection. Check it is in the right mode and nothing else holds port 9100.'
          : /ETIMEDOUT|after \d+ms/i.test(err) ? 'The printer did not answer in time — usually Wi-Fi drop-out or the printer asleep.'
          : /paper|cover|drawer/i.test(err) ? 'The printer reported a physical fault. Check paper and that the cover is shut.'
          : null;
        const downMins = mins(h.last_success_at);
        const longDead = downMins != null && downMins > 60 * 24 * 7;   // over a week
        problems.push({
          area: 'printer',
          // Down for a week or more is almost certainly kit that was removed or
          // never reconfigured, not a fault to chase mid-service. Saying so
          // stops the assistant sending someone to check a printer that has not
          // existed since April.
          severity: longDead ? 'low' : h.status === 'offline' ? 'high' : 'medium',
          stale: longDead || undefined,
          what: `Printer ${h.printer_id} is ${h.status}`,
          detail: err || null,
          since: h.last_success_at ? `last printed ${ago(h.last_success_at)}` : 'has never printed',
          failures: h.consecutive_failures || 0,
          suggested_fix: longDead
            ? 'This has been down long enough that it is probably no longer installed. Confirm whether it still exists before chasing it.'
            : hint,
        });
      }

      if ((stuck || []).length) {
        const n = stuck.length;
        problems.push({
          area: 'printing', severity: 'high',
          what: `${n} ticket${n === 1 ? '' : 's'} waiting over 10 minutes to print`,
          detail: stuck.slice(0, 5).map(j => `${j.job_type || 'ticket'} sent ${ago(j.created_at)}${j.printer_ip ? ` to ${j.printer_ip}` : ''}`).join('; '),
          since: `oldest sent ${ago(stuck[0].created_at)}`,
          suggested_fix: 'The POS that sends the tickets is off, asleep or not on the same Wi-Fi as the printer. Open the POS app on that device, then check the printer is on. The tickets print as soon as the POS reaches it.',
        });
      }
      // Only a venue that runs a LAN print agent has a row here. No row is normal, not a fault.
      const agent = (agents || [])[0];
      const agentAge = agent ? Math.round((now - new Date(agent.last_seen).getTime()) / 1000) : null;
      if (agent && agentAge > 120) {
        problems.push({ area: 'print agent', severity: 'high',
          what: `Print agent "${agent.hostname}" last checked in ${Math.round(agentAge / 60)} min ago`,
          detail: 'It should check in every few seconds, so it has probably stopped or lost the network.',
          suggested_fix: 'Restart the print agent on ' + agent.hostname + '.' });
      }

      for (const a of alerts || []) {
        problems.push({
          area: 'ops alert', severity: a.severity === 'critical' ? 'high' : a.severity === 'major' ? 'medium' : 'low',
          what: a.title, detail: a.body || null,
          since: `raised ${ago(a.created_at)}`, alert_type: a.type,
          suggested_fix: a.type === 'temp_breach' ? 'Check the unit and record the reading again. If it is still out, move the stock and log the corrective action.' : null,
        });
      }

      // A queue is not an error, but an order sitting far too long is.
      const stale = (queue || []).filter(o => mins(o.created_at) > 45);
      if (stale.length) {
        problems.push({
          area: 'orders', severity: 'medium',
          what: `${stale.length} order${stale.length === 1 ? '' : 's'} still open after 45+ minutes`,
          detail: stale.slice(0, 5).map(o => `${o.channel || 'order'} ${String(o.id).slice(0, 8)} — ${mins(o.created_at)} min in ${o.status}`).join('; '),
          suggested_fix: 'Check whether these were served and never bumped, or genuinely missed.',
        });
      }

      const order = { high: 0, medium: 1, low: 2 };
      problems.sort((a, b) => order[a.severity] - order[b.severity]);
      return { result: {
        healthy: problems.length === 0,
        checked: ['printers', 'tickets waiting to print', 'ops alerts', 'order queue'],
        problem_count: problems.length,
        problems,
        note: 'These are live operational signals. The POS does not keep a crash log, so a fault that leaves no trace here will not appear.',
      } };
    }

    case 'get_printer_status': {
      if (!supabase || !locationId) return { result: { error: 'Not connected' } };
      const [{ data: health }, { data: agents }] = await Promise.all([
        supabase.from('printer_health').select('*').eq('location_id', locationId),
        supabase.from('printer_agents').select('*').eq('location_id', locationId),
      ]);
      const now = Date.now();
      const printers = (health || []).map(h => ({
        printer_id:   h.printer_id,
        status:       h.status,
        last_success: h.last_success_at ? `${Math.round((now - new Date(h.last_success_at)) / 60000)}min ago` : 'never',
        last_error:   h.last_error || null,
        failures:     h.consecutive_failures || 0,
      }));
      // 15 Oct 2026: no venue runs a LAN print agent (the till prints through its own bridge), so
      // a missing row is the normal case and is never reported as a fault.
      const agent = agents?.[0];
      const agentStatus = agent
        ? { hostname: agent.hostname, last_seen: `${Math.round((now - new Date(agent.last_seen)) / 1000)}s ago`, status: agent.status }
        : { status: 'none', note: 'The POS prints straight to the printers. No print agent is needed.' };
      return { result: { printers, agent: agentStatus } };
    }

    case 'get_allergen_info': {
      const { menuItems = [] } = storeState;
      const query = toolInput.item_name?.toLowerCase() || '';
      const item = menuItems.find(i => i.name?.toLowerCase().includes(query));
      if (!item) return { result: { error: `No menu item found matching "${toolInput.item_name}"` } };
      return {
        result: {
          name:      item.name,
          allergens: item.allergens?.length ? item.allergens.join(', ') : 'None declared',
          contains:  item.allergens || [],
        },
      };
    }

    case 'get_floor_status': {
      const { tables = [] } = storeState;
      const occupied  = tables.filter(t => t.session?.items?.length > 0).length;
      const seated    = tables.filter(t => t.session && !t.session.items?.length).length;
      const available = tables.length - occupied - seated;
      return {
        result: { total_tables: tables.length, occupied, seated_no_order: seated, available },
      };
    }

    case 'get_open_tables': {
      const { tables = [] } = storeState;
      const now = Date.now();
      const open = tables
        .filter(t => t.session)
        .map(t => {
          const s = t.session;
          const subtotal = (s.items || []).filter(i => !i.voided).reduce((sum, i) => sum + (i.price || 0) * (i.qty || 1), 0);
          const seatedMins = s.seatedAt ? Math.round((now - s.seatedAt) / 60000) : null;
          return {
            table: t.label,
            covers: s.covers || 0,
            server: s.server || 'unassigned',
            items: (s.items || []).filter(i => !i.voided).length,
            subtotal: `${money(subtotal)}`,
            seated_mins: seatedMins,
            seated_for: seatedMins != null ? `${Math.floor(seatedMins / 60) > 0 ? Math.floor(seatedMins / 60) + 'h ' : ''}${seatedMins % 60}m` : 'unknown',
          };
        })
        .sort((a, b) => (b.seated_mins || 0) - (a.seated_mins || 0));
      return { result: { open_count: open.length, tables: open } };
    }

    case 'search_item_sales': {
      const query = (toolInput.query || '').toLowerCase();
      const got = await checksFor(toolInput, locationId, storeState, 'items');
      if (got.error) return { result: { error: got.error } };
      const matches = {};
      got.checks.forEach(c => (c.items || []).forEach(i => {
        if ((i.name || '').toLowerCase().includes(query)) {
          const key = i.name;
          matches[key] = matches[key] || { qty: 0, revenue: 0 };
          matches[key].qty     += (i.qty || 1);
          matches[key].revenue += (i.price || 0) * (i.qty || 1);
        }
      }));
      const sorted = Object.entries(matches).sort((a, b) => b[1].qty - a[1].qty);
      const results = sorted.map(([name, d]) => ({ name, qty_sold: d.qty, revenue: `${money(d.revenue)}` }));
      const totalQty = sorted.reduce((s, [, d]) => s + d.qty, 0);
      const totalRev = sorted.reduce((s, [, d]) => s + d.revenue, 0);
      if (!results.length) return { result: { ...periodOf(got), found: false, query, message: `No sales found for "${toolInput.query}" ${got.label}` } };
      return { result: { ...periodOf(got), query: toolInput.query, found: true, total_sold: totalQty, total_revenue: `${money(totalRev)}`, breakdown: results } };
    }

    case 'get_hourly_breakdown': {
      const got = await checksFor(toolInput, locationId, storeState, 'total, covers, closed_at');
      if (got.error) return { result: { error: got.error } };
      const hourMap = {};
      got.checks.forEach(c => {
        if (!c.closed_at) return;
        const h = hourOf(c.closed_at);
        hourMap[h] = hourMap[h] || { checks: 0, revenue: 0, covers: 0 };
        hourMap[h].checks++;
        hourMap[h].revenue += c.total;
        hourMap[h].covers  += c.covers;
      });
      // keyed by the venue hour (0 to 23) and sorted as numbers, then labelled the venue's way
      const keys = Object.keys(hourMap).map(Number).sort((a, b) => a - b);
      const hours = keys.map((h) => { const d = hourMap[h]; return { hour: hourText(h), checks: d.checks, covers: d.covers, revenue: `${money(d.revenue)}` }; });
      const peakKey = keys.length ? keys.reduce((a, b) => (hourMap[b].revenue > hourMap[a].revenue ? b : a)) : null;
      return { result: { ...periodOf(got), ...(got.range && got.range.days > 1 ? { note: `Each hour adds up all ${got.range.days} days.` } : {}), hours, peak_hour: peakKey != null ? hourText(peakKey) : 'n/a', peak_revenue: money(peakKey != null ? hourMap[peakKey].revenue : 0) } };
    }

    case 'get_payment_breakdown': {
      const got = await checksFor(toolInput, locationId, storeState, 'total, method, tip, covers');
      if (got.error) return { result: { error: got.error } };
      const byMethod = {};
      got.checks.forEach(c => {
        const m = c.method;
        byMethod[m] = byMethod[m] || { count: 0, total: 0, tips: 0 };
        byMethod[m].count++;
        byMethod[m].total += c.total;
        byMethod[m].tips  += c.tip;
      });
      const breakdown = Object.entries(byMethod).map(([method, d]) => ({
        method, checks: d.count,
        revenue: `${money(d.total)}`,
        tips: d.tips > 0 ? `${money(d.tips)}` : null,
        avg_check: `${money((d.total / d.count))}`,
      }));
      const totalTips = got.checks.reduce((s, c) => s + c.tip, 0);
      return { result: { ...periodOf(got), breakdown, total_tips: `${money(totalTips)}` } };
    }

    case 'get_server_performance': {
      const got = await checksFor(toolInput, locationId, storeState, 'total, covers, server');
      if (got.error) return { result: { error: got.error } };
      const serverMap = {};
      got.checks.forEach(c => {
        const name = c.server;
        serverMap[name] = serverMap[name] || { checks: 0, covers: 0, revenue: 0 };
        serverMap[name].checks++;
        serverMap[name].covers  += c.covers;
        serverMap[name].revenue += c.total;
      });
      const servers = Object.entries(serverMap)
        .sort((a, b) => b[1].revenue - a[1].revenue)
        .map(([name, d]) => ({
          server: name, checks: d.checks, covers: d.covers,
          revenue: `${money(d.revenue)}`,
          avg_check: `${money((d.revenue / d.checks))}`,
        }));
      return { result: { ...periodOf(got), servers } };
    }

    case 'get_covers_report': {
      const got = await checksFor(toolInput, locationId, storeState, 'covers, server, closed_at');
      if (got.error) return { result: { error: got.error } };
      const totalCovers = got.checks.reduce((s, c) => s + c.covers, 0);
      const byServer = {};
      const byHour = {};
      got.checks.forEach(c => {
        byServer[c.server] = (byServer[c.server] || 0) + c.covers;
        if (c.closed_at) {
          const h = hourOf(c.closed_at);
          byHour[h] = (byHour[h] || 0) + c.covers;
        }
      });
      return {
        result: {
          ...periodOf(got),
          total_covers: totalCovers,
          by_server: Object.entries(byServer).sort((a,b)=>b[1]-a[1]).map(([s,c])=>({ server:s, covers:c })),
          by_hour: Object.keys(byHour).map(Number).sort((a,b)=>a-b).map((h)=>({ hour:hourText(h), covers:byHour[h] })),
        },
      };
    }

    case 'get_shift_summary': {
      const { tables = [] } = storeState;
      const sod = dayStart();
      let checks = [];
      if (locationId && supabase) {
        const { data } = await supabase.from('closed_checks')
          .select('total, covers, method, items, tip').eq('location_id', locationId)
          .gte('closed_at', sod.toISOString());
        checks = data || [];
      } else {
        checks = (storeState.closedChecks || []).filter(c => c.closedAt && new Date(c.closedAt) >= sod);
      }
      const revenue = checks.reduce((s, c) => s + (c.total || 0), 0);
      const covers  = checks.reduce((s, c) => s + (c.covers || 1), 0);
      const occupied = tables.filter(t => t.session?.items?.length > 0).length;
      const onFloor  = tables.filter(t => t.session?.items?.length > 0)
        .reduce((s, t) => s + (t.session?.items?.filter(i=>!i.voided).reduce((x,i)=>x+(i.price||0)*(i.qty||1),0)||0), 0);
      const itemMap = {};
      checks.forEach(c => (c.items || []).forEach(i => {
        itemMap[i.name] = (itemMap[i.name] || 0) + (i.qty || 1);
      }));
      const topItem = Object.entries(itemMap).sort((a,b)=>b[1]-a[1])[0];
      return {
        result: {
          closed_checks: checks.length,
          revenue: `${money(revenue)}`,
          covers_done: covers,
          avg_check: checks.length ? `${money((revenue/checks.length))}` : money(0),
          open_tables: occupied,
          revenue_on_floor: `${money(onFloor)}`,
          top_item_today: topItem ? `${topItem[0]} (${topItem[1]} sold)` : 'none',
        },
      };
    }

    case 'get_item_detail': {
      const { menuItems = [], menuCategories = [], modifierGroupDefs = [] } = storeState;
      const query = (toolInput.item_name || '').toLowerCase();
      const matches = menuItems.filter(i => !i.archived && (i.name || '').toLowerCase().includes(query));
      if (!matches.length) return { result: { found: false, message: `No item found matching "${toolInput.item_name}"` } };
      return {
        result: {
          found: true,
          items: matches.slice(0, 3).map(i => {
            const cat = menuCategories.find(c => c.id === (i.cat || i.categoryId));
            const mods = (i.assignedModifierGroups || []).map(mg => {
              const group = modifierGroupDefs.find(g => g.id === (mg.groupId || mg));
              return group ? group.name : mg.groupId || mg;
            });
            return {
              name: i.name,
              price: `${money((i.price || 0))}`,
              category: cat?.label || cat?.name || 'Unknown',
              description: i.description || null,
              allergens: i.allergens?.length ? i.allergens.join(', ') : 'None declared',
              modifiers: mods.length ? mods.join(', ') : 'None',
            };
          }),
        },
      };
    }

    case 'get_menu_items': {
      const { menuItems = [], menuCategories = [] } = storeState;
      const catFilter = toolInput.category?.toLowerCase();
      let items = menuItems.filter(i => !i.archived);
      if (catFilter) {
        const cat = menuCategories.find(c =>
          c.name?.toLowerCase().includes(catFilter) ||
          c.label?.toLowerCase().includes(catFilter)
        );
        if (cat) items = items.filter(i => i.cat === cat.id || i.categoryId === cat.id);
      }
      return {
        result: {
          count: items.length,
          items: items.slice(0, 50).map(i => {
            const cat = menuCategories.find(c => c.id === (i.cat || i.categoryId));
            return {
              id:       i.id,
              name:     i.name,
              price:    `${money((i.price || 0))}`,
              category: cat?.name || cat?.label || 'Unknown',
            };
          }),
        },
      };
    }

    case 'get_order_history': {
      if (!supabase || !locationId) return { result: { error: 'Not connected' } };
      const limit = Math.min(toolInput.limit || 10, 50);
      const { data } = await supabase
        .from('closed_checks')
        .select('id, total, covers, method, closed_at, tip')
        .eq('location_id', locationId)
        .order('closed_at', { ascending: false })
        .limit(limit);
      const orders = (data || []).map(o => ({
        id:     o.id?.slice(0, 8),
        total:  `${money((o.total || 0))}`,
        covers: o.covers,
        method: o.method,
        tip:    o.tip ? `${money(o.tip)}` : null,
        time:   (o.closed_at && venueTimeOf(o.closed_at)) || '?',
      }));
      return { result: { orders } };
    }

    // ── v5.5.735: broad read tools — 86 / stock / kitchen queue / activity / waitlist / menu ──

    case 'get_86_status': {
      const { eightySixIds = [], menuItems = [], dailyCounts = {} } = storeState;
      const byId = new Map(menuItems.map(i => [i.id, i]));
      const whenMap = {};   // id -> created_at (when it went 86)
      const nameMap = {};   // id -> name, for 86'd ids missing from the loaded menu (e.g. archived)
      if (supabase && locationId) {
        const { data } = await supabase.from('eighty_six').select('item_id, created_at').eq('location_id', locationId);
        (data || []).forEach(r => { whenMap[r.item_id] = r.created_at; });
        // An item can be 86'd then archived — it stays in eighty_six but drops out of menuItems
        // (fetchMenuItems filters archived=false). Resolve those names so we never misreport it.
        const missing = eightySixIds.filter(id => !byId.has(id));
        if (missing.length) {
          const { data: mi } = await supabase.from('menu_items').select('id, name').in('id', missing);
          (mi || []).forEach(r => { nameMap[r.id] = r.name; });
        }
      }
      const nameOf = (id) => byId.get(id)?.name || nameMap[id] || null;
      // Build the FULL 86 list first — a genuinely-86'd id is never dropped, even if unnamed.
      const full = eightySixIds.map(id => ({
        item: nameOf(id) || `Item ${String(id).slice(0, 8)}`,
        since: whenMap[id] ? venueWhenOf(whenMap[id]) : null,
        stock_remaining: dailyCounts[id] ? dailyCounts[id].remaining : null,
      }));
      const q = (toolInput.item_name || '').toLowerCase();
      if (q) {
        const matched = full.filter(x => (x.item || '').toLowerCase().includes(q));
        if (matched.length) return { result: { count: matched.length, eighty_sixed: matched } };
        // No 86'd item matches the name. Only claim "available" if a KNOWN item by that name exists.
        const known = menuItems.find(i => (i.name || '').toLowerCase().includes(q));
        if (known) return { result: { count: 0, eighty_sixed: [], note: `"${known.name}" is NOT currently 86'd (it's available).` } };
        return {
          result: {
            count: 0, eighty_sixed: [],
            note: full.length
              ? `No 86'd item matches "${toolInput.item_name}", but ${full.length} item(s) are 86'd — try search_activity (kind:'stock') for the history.`
              : `No item matching "${toolInput.item_name}", and nothing is currently 86'd.`,
          },
        };
      }
      return { result: { count: full.length, eighty_sixed: full } };
    }

    case 'get_stock_status': {
      const { dailyCounts = {}, menuItems = [], eightySixIds = [] } = storeState;
      const byId = new Map(menuItems.map(i => [i.id, i]));
      const q = (toolInput.item_name || '').toLowerCase();
      let entries = Object.entries(dailyCounts);
      if (q) entries = entries.filter(([id]) => (byId.get(id)?.name || '').toLowerCase().includes(q));
      const rows = entries.map(([id, c]) => {
        const par = c?.par || 0, rem = c?.remaining ?? 0;
        const status = eightySixIds.includes(id) ? '86 (turned off)' : (rem <= 0 ? 'out' : (rem <= Math.max(1, par * 0.2) ? 'low' : 'ok'));
        return { item: byId.get(id)?.name || String(id), remaining: rem, par, status };
      });
      const flagged = rows.filter(r => r.status !== 'ok');
      return { result: { tracked_items: rows.length, low_or_out: q ? rows : flagged, note: rows.length ? undefined : 'No items have daily stock counts set.' } };
    }

    case 'lookup_item': {
      const { menuItems = [], menuCategories = [], modifierGroupDefs = [], eightySixIds = [], dailyCounts = {} } = storeState;
      const q = (toolInput.item_name || '').toLowerCase();
      const matches = menuItems.filter(i => !i.archived && i.type !== 'spacer' && (i.name || '').toLowerCase().includes(q));
      if (!matches.length) return { result: { found: false, message: `No item matching "${toolInput.item_name}"` } };
      return {
        result: {
          found: true,
          items: matches.slice(0, 5).map(i => {
            const cat = menuCategories.find(c => c.id === (i.cat || i.categoryId));
            const variants = menuItems.filter(v => v.parentId === i.id && !v.archived)
              .map(v => ({ name: v.name, price: money(v.price || 0), sold_out: eightySixIds.includes(v.id) }));
            const mods = (i.assignedModifierGroups || [])
              .map(mg => modifierGroupDefs.find(g => g.id === (mg.groupId || mg))?.name).filter(Boolean);
            const dc = dailyCounts[i.id];
            return {
              name: i.name,
              price: money(i.price || 0),
              category: cat?.label || cat?.name || 'Unknown',
              allergens: i.allergens?.length ? i.allergens.join(', ') : 'None declared',
              sold_out_86: eightySixIds.includes(i.id),
              stock_remaining: dc ? dc.remaining : null,
              ...(variants.length ? { variants } : {}),
              ...(mods.length ? { modifiers: mods.join(', ') } : {}),
            };
          }),
        },
      };
    }

    case 'get_order_queue': {
      let rows = [];
      if (supabase && locationId) {
        const since = new Date(Date.now() - 12 * 3600 * 1000).toISOString();
        const { data } = await supabase.from('order_queue')
          .select('ref, source, status, total, customer, created_at')
          .eq('location_id', locationId).gte('created_at', since)
          .order('created_at', { ascending: false }).limit(60);
        rows = data || [];
      } else {
        rows = (storeState.orderQueue || []).map(o => ({ ref: o.ref, source: o.source, status: o.status, total: o.total, customer: o.customer, created_at: o.createdAt || o.sentAt }));
      }
      const done = new Set(['collected', 'completed', 'cancelled', 'delivered', 'refunded']);
      const active = rows.filter(o => !done.has((o.status || '').toLowerCase()));
      const byStatus = {};
      active.forEach(o => { const k = o.status || 'pending'; byStatus[k] = (byStatus[k] || 0) + 1; });
      return {
        result: {
          active: active.length,
          by_status: byStatus,
          orders: active.slice(0, 30).map(o => ({
            ref: o.ref, source: o.source, status: o.status,
            total: o.total != null ? money(o.total) : null,
            customer: o.customer?.name || o.customer?.firstName || null,
            time: o.created_at ? venueTimeOf(o.created_at) : null,
          })),
        },
      };
    }

    case 'search_activity': {
      if (!supabase || !locationId) return { result: { error: 'Not connected' } };
      const hours = Math.min(Math.max(toolInput.hours_back || 24, 1), 168);
      const since = new Date(Date.now() - hours * 3600 * 1000).toISOString();
      let qb = supabase.from('activity_events')
        .select('kind, severity, title, body, actor_name, created_at')
        .eq('location_id', locationId).gte('created_at', since)
        .order('created_at', { ascending: false }).limit(80);
      if (toolInput.kind) qb = qb.eq('kind', toolInput.kind);
      const { data } = await qb;
      let rows = data || [];
      const q = (toolInput.query || '').toLowerCase();
      if (q) rows = rows.filter(r => (r.title || '').toLowerCase().includes(q) || (r.body || '').toLowerCase().includes(q));
      return {
        result: {
          count: rows.length,
          events: rows.slice(0, 40).map(r => ({
            kind: r.kind, what: r.title,
            ...(r.body ? { detail: r.body } : {}),
            ...(r.actor_name ? { by: r.actor_name } : {}),
            when: r.created_at ? venueWhenOf(r.created_at) : null,
          })),
        },
      };
    }

    case 'get_waitlist': {
      const done = new Set(['seated', 'completed', 'cancelled', 'left', 'no_show']);
      const wl = (storeState.waitlist || []).filter(w => !done.has((w.status || '').toLowerCase()));
      return {
        result: {
          waiting: wl.length,
          parties: wl.slice(0, 30).map(w => ({
            name: w.name, size: w.size ?? w.partySize,
            quoted_min: w.quoted ?? w.quotedMinutes,
            status: w.status,
            since: w.addedAt ? (venueTimeOf(w.addedAt) || undefined) : undefined,
          })),
        },
      };
    }

    case 'get_menu_overview': {
      const { menuCategories = [], menuItems = [], eightySixIds = [] } = storeState;
      const live = menuItems.filter(i => !i.archived && i.type !== 'spacer');
      const cats = menuCategories.filter(c => !c.parentId && !c.isSpecial)
        .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0))
        .map(c => {
          const items = live.filter(i => i.cat === c.id || i.categoryId === c.id);
          return { category: c.label || c.name, items: items.length, sold_out: items.filter(i => eightySixIds.includes(i.id)).length };
        });
      return { result: { categories: cats, total_items: live.length, total_86: eightySixIds.length } };
    }

    // 5.12.62: SOPs. Documents marked as SOPs in Back Office (Operations, Documents) keep their words;
    // the venue's SOPs are searched here and the best matches handed to the model to quote from.
    case 'search_sops': {
      const { data, error, absent } = await fetchSops(locationId);
      if (error) return { result: { count: 0, sops: [], titles: [], note: absent ? SOP_WORDS.notSetUp : `Could not read the SOPs: ${error.message || error}` } };
      return { result: searchSops(data, toolInput.query || '') };
    }

    // ── Write tools — return pendingAction, don't execute yet ──────────────────

    case 'add_menu_item': {
      const { menuCategories = [] } = storeState;
      const cat = menuCategories.find(c => c.id === toolInput.category_id);
      return {
        result: {
          preview: true,
          message: `Proposed new item — awaiting your confirmation`,
          item: {
            name:     toolInput.name,
            price:    `${money(Number(toolInput.price))}`,
            category: cat?.name || toolInput.category_id,
          },
        },
        pendingAction: {
          type:    'add_menu_item',
          label:   `Add "${toolInput.name}" at ${money(Number(toolInput.price))} to ${cat?.name || 'menu'}`,
          payload: toolInput,
        },
      };
    }

    case 'update_item_price': {
      const { menuItems = [] } = storeState;
      const item = menuItems.find(i => i.id === toolInput.item_id);
      const oldPrice = item ? `${money((item.price || 0))}` : 'unknown';
      return {
        result: {
          preview: true,
          message: `Proposed price change — awaiting your confirmation`,
          change: {
            item:      toolInput.item_name || item?.name || toolInput.item_id,
            old_price: oldPrice,
            new_price: `${money(Number(toolInput.new_price))}`,
          },
        },
        pendingAction: {
          type:    'update_item_price',
          label:   `Change ${item?.name || toolInput.item_id} from ${oldPrice} to ${money(Number(toolInput.new_price))}`,
          payload: toolInput,
        },
      };
    }

    case 'eighty_six_item': {
      // 5.12.119 (Peter, 27 Nov 2026: "the AI said its done it but doesnt"): lib/ai86.js. The
      // app finds the row itself, options included, and never proposes an 86 on a guessed id.
      return propose86(toolInput, storeState);
    }

    case 'get_current_order': {
      const { tables = [], activeTableId, walkInOrder } = storeState;
      const activeTable = tables.find(t => t.id === activeTableId);
      const session = activeTableId ? activeTable?.session : walkInOrder;
      const items = (session?.items || []).filter(i => !i.voided);
      if (!items.length) {
        return { result: { active: false, message: 'No active order open. Open a table or start a new order on the POS first.' } };
      }
      const subtotal = items.reduce((s, i) => s + (i.price || 0) * i.qty, 0);
      return {
        result: {
          active: true,
          table: activeTable?.label || (activeTableId ? activeTableId : 'Walk-in'),
          covers: session?.covers || 0,
          item_count: items.length,
          items: items.map(i => ({ uid: i.uid, name: i.name, qty: i.qty, price: `${money((i.price||0))}`, notes: i.notes || null })),
          subtotal: `${money(subtotal)}`,
        },
      };
    }

    case 'remove_from_order': {
      const { menuItems = [], tables = [], activeTableId, walkInOrder } = storeState;
      const activeTable = tables.find(t => t.id === activeTableId);
      const session = activeTableId ? activeTable?.session : walkInOrder;
      const items = (session?.items || []).filter(i => !i.voided);
      const query = (toolInput.item_name || '').toLowerCase();
      const match = items.find(i => i.name?.toLowerCase().includes(query));
      if (!match) return { result: { found: false, message: `"${toolInput.item_name}" not found in the current order.` } };
      return {
        result: {
          preview: true,
          message: `Proposed removal — awaiting your confirmation`,
          item: match.name, qty: toolInput.qty || 1,
          reason: toolInput.reason || null,
        },
        pendingAction: {
          type: 'remove_from_order',
          label: `Remove ${toolInput.qty || 1}× ${match.name} from order${toolInput.reason ? ` (${toolInput.reason})` : ''}`,
          payload: { ...toolInput, item_uid: match.uid, item_id: match.id },
        },
      };
    }

    case 'add_to_order': {
      const { menuItems = [], tables = [], activeTableId } = storeState;
      const activeTable = tables.find(t => t.id === activeTableId);
      if (!activeTableId) {
        return { result: { error: 'No active order — staff must open a table or start an order on the POS first.' } };
      }
      const query = toolInput.item_name?.toLowerCase().trim() || '';
      const available = menuItems.filter(i => !i.archived);
      const item = available.find(i => i.name?.toLowerCase() === query)
                || available.find(i => i.name?.toLowerCase().includes(query))
                || available.find(i => query.includes(i.name?.toLowerCase()));
      if (!item) {
        const names = available.slice(0, 20).map(i => i.name).join(', ');
        return { result: { error: `No menu item found matching "${toolInput.item_name}". Available items include: ${names}` } };
      }
      // 5.12.123 (lib/combo.js): a Combo with steps is rung up from the POS menu, where its steps
      // are asked. The assistant never proposes adding one (store.addItem would refuse it anyway).
      if (comboPosOnly(item)) return { result: { error: comboNotHereWords(item) } };
      const qty = toolInput.qty || 1;
      return {
        result: {
          preview: true,
          message: 'Proposed order addition — awaiting confirmation',
          item: { name: item.name, price: `${money(item.price)}`, qty, notes: toolInput.notes || null },
          table: activeTable?.label || activeTableId,
          total: `${money((item.price * qty))}`,
        },
        pendingAction: {
          type:  'add_to_order',
          label: `Add ${qty}× ${item.name} (${money(item.price)}) to ${activeTable?.label || 'current order'}${toolInput.notes ? ` — note: "${toolInput.notes}"` : ''}`,
          payload: { item, qty, notes: toolInput.notes || '' },
        },
      };
    }

    case 'apply_order_discount': {
      const { tables = [], activeTableId } = storeState;
      const activeTable = tables.find(t => t.id === activeTableId);
      if (!activeTableId) {
        return { result: { error: 'No active order open.' } };
      }
      const display = toolInput.type === 'percent'
        ? `${toolInput.value}% off`
        : `${money(Number(toolInput.value))} off`;
      return {
        result: {
          preview: true,
          message: 'Proposed discount — awaiting confirmation',
          discount: display,
          reason: toolInput.reason,
          table: activeTable?.label || activeTableId,
        },
        pendingAction: {
          type:  'apply_order_discount',
          label: `Apply ${display} to ${activeTable?.label || 'current order'} — reason: ${toolInput.reason}`,
          payload: { ...toolInput, tableId: activeTableId },
        },
      };
    }

    default:
      return { result: { error: `Unknown tool: ${toolName}` } };
  }
}

/**
 * Execute a confirmed write action.
 * Only called after the user explicitly confirms.
 */
export async function executeConfirmedAction(action, storeActions = {}) {
  const { type, payload } = action;

  switch (type) {
    case 'add_menu_item': {
      const { addMenuItem } = storeActions;
      if (!addMenuItem) return { ok: false, error: 'Not available' };
      const newItem = {
        id:         `item-ai-${Date.now()}`,
        name:       payload.name,
        price:      Number(payload.price),
        categoryId: payload.category_id,
        description: payload.description || '',
        allergens:  [],
        archived:   false,
      };
      // v5.5.797: duplicate-name guard — the store refuses a live top-level
      // product whose name matches an existing one (returns null).
      // 15 Dec 2026 (lib/menuRules.js rule 12): a sub item's name counts too. The assistant says it
      // in the same words as Back Office Menu (nameTakenWords): when the name belongs to a sub item
      // that is only an option, they say how to put THAT one on sale instead of making a second.
      const list = typeof storeActions.getMenuItems === 'function' ? storeActions.getMenuItems() : [];
      const clash = findNameClash(list, payload.name);
      if (clash) return { ok: false, error: nameTakenWords(payload.name, clash) };
      const created = await addMenuItem(newItem);
      if (!created) return { ok: false, error: `"${payload.name}" is already the name of an item at this site. Two items cannot share a name, so choose a different one.` };
      return { ok: true, message: `"${payload.name}" added to the menu at ${money(Number(payload.price))}` };
    }

    case 'update_item_price': {
      const { updateMenuItem } = storeActions;
      if (!updateMenuItem) return { ok: false, error: 'Not available' };
      await updateMenuItem(payload.item_id, { price: Number(payload.new_price) });
      return { ok: true, message: `Price updated to ${money(Number(payload.new_price))}` };
    }

    case 'eighty_six_item': {
      // 5.12.119: it only says "86'd" when the 86 list holds the row afterwards (lib/ai86.js).
      return confirm86(payload, storeActions);
    }

    case 'add_to_order': {
      const { addItem } = storeActions;
      if (!addItem) return { ok: false, error: 'Not available' };
      addItem(payload.item, [], null, { qty: payload.qty || 1, notes: payload.notes || '' });
      return { ok: true, message: `${payload.qty || 1}× ${payload.item.name} added to the order` };
    }

    case 'remove_from_order': {
      const { voidItem, activeTableId } = storeActions;
      if (!voidItem) return { ok: false, error: 'Not available' };
      voidItem(payload.item_uid, activeTableId);
      return { ok: true, message: `${payload.item_name || 'Item'} removed from the order` };
    }

    case 'apply_order_discount': {
      const { applyDiscount } = storeActions;
      if (!applyDiscount) return { ok: false, error: 'Discount not available' };
      applyDiscount({ type: payload.type, value: payload.value, reason: payload.reason, tableId: payload.tableId });
      const display = payload.type === 'percent' ? `${payload.value}%` : `${money(Number(payload.value))}`;
      return { ok: true, message: `${display} discount applied — ${payload.reason}` };
    }

    default:
      return { ok: false, error: 'Unknown action type' };
  }
}
