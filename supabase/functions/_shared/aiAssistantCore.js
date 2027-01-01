// supabase/functions/_shared/aiAssistantCore.js
//
// 5.12.224: the AI assistant on the SERVER (edge function ai-assistant), so it works in the phone
// Owner app and Manager app, which have no Back Office in them to run the tools. Peter, 7 Dec 2026.
//
// Everything here is PURE (no Deno, no network): node --test drives it with a fixed clock. It holds
//   - the dates: a period ("yesterday", "last_month") or YYYY-MM-DD dates as VENUE business days on
//     the venue's own clock (time zone + business day start). It is a port of src/lib/aiPeriod.js
//     (the Back Office assistant's copy, which reads its clock through reports/_filters.js) and a
//     parity test runs both on the same inputs so the two never drift;
//   - the Daily trading sums (trading-report day rows), the same as aiPeriod.js sumTrading;
//   - the check by check views (summary, top items, item search, hourly, payments, servers, covers)
//     from closed_checks rows, counted the way the Back Office assistant counts them;
//   - the role gate (full, view, none) and the stripping of labour and profit for 'view';
//   - the tool definitions, the system prompt, the message cleaner and the agent loop (the model
//     call and the tools are handed in, so the loop is tested with fakes).

import { addDays as bdAddDays, isYmd as bdIsYmd, businessDayOf, businessDayStartMs, venueZone, wallClock } from './businessDay.js';
import { hhmmText } from './venueDates.js';
import { usWords, venueText } from './venueWords.js';

// ── the clock ────────────────────────────────────────────────────────────────────────────────

/** A venue clock: { timeZone, dayStart }. No zone = Europe/London; no start = midnight (the reports' rule). */
export function clockOf(c = {}) {
  return { timeZone: venueZone(c.timeZone || c.timezone || c.tz), dayStart: c.dayStart || c.businessDayStart || '00:00' };
}

export const addDays = bdAddDays;
export const isYmd = bdIsYmd;

export function dayCount(fromDay, toDay) {
  return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86400000) + 1;
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** 0 = Monday ... 6 = Sunday. */
export function weekdayIndex(ymd) {
  return (new Date(`${ymd}T00:00:00Z`).getUTCDay() + 6) % 7;
}
export const weekdayName = (ymd) => WEEKDAYS[weekdayIndex(ymd)];

/** The venue's business day that is trading now. */
export function venueToday(clock, nowMs = Date.now()) {
  const c = clockOf(clock);
  return businessDayOf(nowMs, c.timeZone, c.dayStart);
}

/** Business days fromDay..toDay as instants: from = the first day's start, to = the last ms before the day after. */
export function dayWindowOf(fromDay, toDay, clock) {
  const c = clockOf(clock);
  const fromMs = businessDayStartMs(fromDay, c.timeZone, c.dayStart);
  const endMs = businessDayStartMs(addDays(toDay, 1), c.timeZone, c.dayStart);
  return { from: new Date(fromMs), to: new Date(endMs - 1), fromIso: new Date(fromMs).toISOString(), endIso: new Date(endMs).toISOString() };
}

// ── periods ──────────────────────────────────────────────────────────────────────────────────

export const AI_PERIODS = [
  'today', 'yesterday', 'this_week', 'last_week', 'this_month', 'last_month',
  'last_7_days', 'last_30_days', 'this_year', 'last_year', 'custom',
];

const LABEL = {
  today: 'today', yesterday: 'yesterday', this_week: 'this week', last_week: 'last week',
  this_month: 'this month', last_month: 'last month', last_7_days: 'the last 7 days',
  last_30_days: 'the last 30 days', this_year: 'this year so far', last_year: 'last year',
};

/**
 * Turn the model's words into venue business days, on the venue's clock.
 * @param {{ period?: string, from?: string, to?: string, date?: string }} input
 * @param {{ timeZone?: string, timezone?: string, dayStart?: string }} clock
 * @returns {{ ok: true, fromDay, toDay, from: Date, to: Date, fromIso, endIso, days, label, today }
 *          | { ok: false, error: string }}
 */
export function resolvePeriod(input = {}, clock = {}, nowMs = Date.now()) {
  const today = venueToday(clock, nowMs);
  let inp = input || {};
  let period = inp.period || (inp.date || inp.from || inp.to ? 'custom' : 'today');
  let fromDay; let toDay; let label;
  if (inp.date && !inp.from && !inp.to) { inp = { ...inp, from: inp.date, to: inp.date }; period = 'custom'; }

  switch (period) {
    case 'today': fromDay = today; toDay = today; break;
    case 'yesterday': fromDay = addDays(today, -1); toDay = fromDay; break;
    // The week starts on Monday (the reports' default).
    case 'this_week': fromDay = addDays(today, -weekdayIndex(today)); toDay = today; break;
    case 'last_week': fromDay = addDays(today, -weekdayIndex(today) - 7); toDay = addDays(fromDay, 6); break;
    case 'this_month': fromDay = `${today.slice(0, 7)}-01`; toDay = today; break;
    case 'last_month': toDay = addDays(`${today.slice(0, 7)}-01`, -1); fromDay = `${toDay.slice(0, 7)}-01`; break;
    case 'last_7_days': fromDay = addDays(today, -6); toDay = today; break;
    case 'last_30_days': fromDay = addDays(today, -29); toDay = today; break;
    case 'this_year': fromDay = `${today.slice(0, 4)}-01-01`; toDay = today; break;
    case 'last_year': { const y = Number(today.slice(0, 4)) - 1; fromDay = `${y}-01-01`; toDay = `${y}-12-31`; break; }
    case 'custom': {
      const f = inp.from || inp.to; const t = inp.to || inp.from;
      if (!isYmd(f) || !isYmd(t)) return { ok: false, error: 'Give the dates as YYYY-MM-DD.' };
      fromDay = f <= t ? f : t; toDay = f <= t ? t : f;
      break;
    }
    default:
      return { ok: false, error: `Unknown period "${period}". Use one of: ${AI_PERIODS.join(', ')}.` };
  }
  label = period === 'custom' ? (fromDay === toDay ? fromDay : `${fromDay} to ${toDay}`) : LABEL[period];

  if (fromDay > today) return { ok: false, error: `${fromDay} has not happened yet (today is ${today}).` };
  if (toDay > today) toDay = today;
  const w = dayWindowOf(fromDay, toDay, clock);
  return { ok: true, fromDay, toDay, from: w.from, to: w.to, fromIso: w.fromIso, endIso: w.endIso, days: dayCount(fromDay, toDay), label, today };
}

/**
 * The period to compare with: the same length straight before, or the same dates a year earlier.
 * A year earlier keeps the weekday when the period is a week or less (Mon 1 Dec vs Mon 2 Dec),
 * the calendar dates otherwise.
 */
export function comparePeriod(range, mode = 'previous_period', clock = {}) {
  let fromDay; let toDay; let label;
  if (mode === 'same_period_last_year') {
    const shift = range.days <= 7 ? -364 : null;
    const back = (d) => (shift != null ? addDays(d, shift) : `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`.replace(/-02-29$/, '-02-28'));
    fromDay = back(range.fromDay); toDay = back(range.toDay); label = 'the same period last year';
  } else {
    toDay = addDays(range.fromDay, -1); fromDay = addDays(toDay, -(range.days - 1)); label = 'the period before';
  }
  const w = dayWindowOf(fromDay, toDay, clock);
  return { ok: true, fromDay, toDay, from: w.from, to: w.to, fromIso: w.fromIso, endIso: w.endIso, days: dayCount(fromDay, toDay), label: `${label} (${fromDay} to ${toDay})` };
}

/** Split a range into pieces of at most `max` days (trading-report answers up to 120 days a call). */
export function chunkDays(fromDay, toDay, max = 120) {
  const out = [];
  let a = fromDay;
  while (a <= toDay) {
    const b = addDays(a, max - 1);
    out.push([a, b < toDay ? b : toDay]);
    a = addDays(b, 1);
  }
  return out;
}

/** Percent change, one decimal, or null when there is nothing to compare with. */
export function pctChange(now, before) {
  const n = Number(now) || 0; const b = Number(before) || 0;
  if (!b) return null;
  return Math.round(((n - b) / Math.abs(b)) * 1000) / 10;
}

// ── Daily trading sums ───────────────────────────────────────────────────────────────────────

/** Sum the trading-report answers for the pieces of one range (aiPeriod.js sumTrading, the same). */
export function sumTrading(parts) {
  const rows = parts.flatMap((p) => p?.rows || []);
  const s = (k) => Math.round(rows.reduce((t, r) => t + (Number(r[k]) || 0), 0) * 100) / 100;
  const net = s('actual_sales');
  const labour = s('labour_actual');
  const trading = rows.filter((r) => (Number(r.actual_sales) || 0) > 0);
  const best = trading.reduce((a, r) => (!a || r.actual_sales > a.actual_sales ? r : a), null);
  const worst = trading.reduce((a, r) => (!a || r.actual_sales < a.actual_sales ? r : a), null);
  return {
    rows,
    net_sales: net,
    gross_sales: s('gross_sales'),
    vat: s('vat'),
    refunds: s('refunds'),
    refund_count: rows.reduce((n, r) => n + (Number(r.refund_count) || 0), 0),
    labour,
    labour_pct: net > 0 ? Math.round((labour / net) * 1000) / 10 : null,
    gross_profit: s('gp_actual'),
    operating_profit: s('op_actual'),
    waste: s('waste'),
    // 5.12.355: a food hall office site's rent from its kitchens (inside net_sales), or the read failed.
    ...(rows.some((r) => r.rent_income != null) ? { rent: s('rent_income') } : {}),
    ...(parts.some((p) => p?.rent_error) ? { rent_error: 'Hall rent could not be read' } : {}),
    trading_days: trading.length,
    average_day: trading.length ? Math.round((net / trading.length) * 100) / 100 : 0,
    best_day: best ? { date: best.date, net_sales: best.actual_sales } : null,
    worst_day: worst ? { date: worst.date, net_sales: worst.actual_sales } : null,
  };
}

/** Day rows for a short range, month rows for a long one (aiPeriod.js periodBreakdown, the same). */
export function periodBreakdown(rows, maxDays = 31) {
  if (rows.length <= maxDays) {
    return { by: 'day', rows: rows.map((r) => ({ date: r.date, net_sales: r.actual_sales, labour: r.labour_actual })) };
  }
  const m = new Map();
  for (const r of rows) {
    const k = String(r.date).slice(0, 7);
    const v = m.get(k) || { month: k, net_sales: 0, labour: 0 };
    v.net_sales += Number(r.actual_sales) || 0; v.labour += Number(r.labour_actual) || 0;
    m.set(k, v);
  }
  return { by: 'month', rows: [...m.values()].map((v) => ({ month: v.month, net_sales: Math.round(v.net_sales * 100) / 100, labour: Math.round(v.labour * 100) / 100 })) };
}

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** Add several venues' sums together, one total per currency (pounds are never added to dollars). */
export function combineByCurrency(list) {
  const by = new Map();
  for (const v of list || []) {
    const cur = String(v.currency || 'GBP').toUpperCase();
    const t = v.totals || {};
    const g = by.get(cur) || { currency: cur, venues: 0, net_sales: 0, gross_sales: 0, vat: 0, refunds: 0, labour: 0, gross_profit: 0, operating_profit: 0, waste: 0 };
    g.venues += 1;
    for (const k of ['net_sales', 'gross_sales', 'vat', 'refunds', 'labour', 'gross_profit', 'operating_profit', 'waste']) g[k] = r2(g[k] + (Number(t[k]) || 0));
    // 5.12.355 review: a food hall office site's rent is money moving inside the company: left out
    // of a total of several venues, and named (hall_rent_left_out). One venue alone keeps it.
    const rent = (list || []).length > 1 ? Number(t.rent) || 0 : 0;
    if (rent) {
      for (const k of ['net_sales', 'gross_sales', 'gross_profit', 'operating_profit']) g[k] = r2(g[k] - rent);
      g.hall_rent_left_out = r2((g.hall_rent_left_out || 0) + rent);
    }
    if (t.rent_error) g.hall_rent_error = t.rent_error;
    by.set(cur, g);
  }
  return [...by.values()].map((g) => ({ ...g, labour_pct: g.net_sales > 0 ? Math.round((g.labour / g.net_sales) * 1000) / 10 : null }));
}

// ── money ────────────────────────────────────────────────────────────────────────────────────

/** An amount in the venue's currency, the venue's way: "£1,234.50", "$1,234.50". */
export function moneyText(n, currency = 'GBP') {
  const cur = String(currency || 'GBP').toUpperCase();
  const v = Number(n) || 0;
  try {
    return new Intl.NumberFormat(cur === 'USD' ? 'en-US' : 'en-GB', { style: 'currency', currency: cur }).format(v);
  } catch {
    return `${cur} ${v.toFixed(2)}`;
  }
}

/** The Daily trading figures for one venue (or one currency's total), money written out. */
export function salesPeriodResult(range, t, currency) {
  const m = (n) => moneyText(n, currency);
  const b = periodBreakdown(t.rows || []);
  return {
    period: range.label, from: range.fromDay, to: range.toDay, days: range.days, currency,
    net_sales: m(t.net_sales), gross_sales: m(t.gross_sales), vat: m(t.vat),
    refunds: m(t.refunds), refund_count: t.refund_count,
    labour_cost: m(t.labour), labour_pct_of_sales: t.labour_pct,
    gross_profit: m(t.gross_profit), operating_profit: m(t.operating_profit), waste: m(t.waste),
    trading_days: t.trading_days, average_day: m(t.average_day),
    best_day: t.best_day ? { date: t.best_day.date, net_sales: m(t.best_day.net_sales) } : null,
    worst_day: t.worst_day ? { date: t.worst_day.date, net_sales: m(t.worst_day.net_sales) } : null,
    breakdown: { by: b.by, rows: b.rows.map((r) => ({ ...r, net_sales: m(r.net_sales), labour: m(r.labour) })) },
  };
}

/** The comparison block: the other period's net sales and labour, and the change. */
export function compareResult(cr, now, before, currency) {
  const m = (n) => moneyText(n, currency);
  return {
    period: cr.label, net_sales: m(before.net_sales), labour_cost: m(before.labour), labour_pct_of_sales: before.labour_pct,
    trading_days: before.trading_days,
    net_sales_change_pct: pctChange(now.net_sales, before.net_sales),
    labour_change_pct: pctChange(now.labour, before.labour),
  };
}

// ── checks ───────────────────────────────────────────────────────────────────────────────────

/** The closed_checks columns the check by check views read. */
export const DETAIL_CHECK_COLS = 'id, closed_at, total, covers, tip, method, payment_method, server, items, voided, status';
/** Check by check reads cover a month at most, and stop at this many checks. */
export const MAX_DETAIL_DAYS = 31;
export const MAX_DETAIL_ROWS = 20000;
export const TOO_MANY_WORDS = 'There are too many sales to read one by one. Ask for a shorter period.';

/** One shape for a check (aiPeriod.js normCheck, the same). */
export function normCheck(c) {
  const closed = c.closed_at || (c.closedAt ? new Date(c.closedAt).toISOString() : null);
  return {
    total: Number(c.total) || 0,
    covers: Number(c.covers) || 1,
    tip: Number(c.tip) || 0,
    method: c.method || c.payment_method || 'unknown',
    server: c.server || 'Unknown',
    items: c.items || [],
    closed_at: closed,
  };
}

/** The checks that count: never a voided one; demo checks only at a demo venue. */
export function countedChecks(rows, { demoVenue = false } = {}) {
  let demoLeft = 0;
  const out = [];
  for (const r of rows || []) {
    if (!r) continue;
    if (r.voided === true || String(r.status || '').toLowerCase() === 'voided') continue;
    if (!demoVenue && typeof r.id === 'string' && r.id.startsWith('demo-')) { demoLeft += 1; continue; }
    out.push(normCheck(r));
  }
  return { checks: out, demoLeft };
}

/** The venue hour (0 to 23) of an instant. */
export function venueHourOf(ts, clock) {
  const ms = typeof ts === 'number' ? ts : Date.parse(ts);
  if (!Number.isFinite(ms)) return null;
  return Math.floor(wallClock(ms, clockOf(clock).timeZone).minutes / 60);
}

export const hourWords = (h, currency) => hhmmText(`${String(h).padStart(2, '0')}:00`, currency);

export const DETAIL_VIEWS = ['summary', 'top_items', 'item_search', 'hourly', 'payments', 'servers', 'covers'];

/**
 * One check by check view. Money is written out in `currency`, hours on the venue clock.
 * @param {string} view  one of DETAIL_VIEWS
 * @param {ReturnType<typeof normCheck>[]} checks
 */
export function detailView(view, checks, { currency = 'GBP', clock = {}, query = '', limit = 5, days = 1 } = {}) {
  const m = (n) => moneyText(n, currency);
  const sum = (f) => checks.reduce((s, c) => s + f(c), 0);
  switch (view) {
    case 'summary': {
      const revenue = sum((c) => c.total);
      return {
        checks: checks.length, revenue: m(revenue), covers: sum((c) => c.covers),
        average_check: m(checks.length ? revenue / checks.length : 0), tips: m(sum((c) => c.tip)),
        card: m(sum((c) => (c.method === 'card' ? c.total : 0))), cash: m(sum((c) => (c.method === 'cash' ? c.total : 0))),
        note: 'Revenue is what the checks came to, tips and service included. Net sales are in get_sales_for_period.',
      };
    }
    case 'top_items':
    case 'item_search': {
      const q = String(query || '').toLowerCase().trim();
      if (view === 'item_search' && !q) return { error: 'Say which item to look for.' };
      const map = new Map();
      for (const c of checks) for (const i of c.items || []) {
        const name = i?.name || 'Item';
        if (view === 'item_search' && !name.toLowerCase().includes(q)) continue;
        const qty = Number(i.qty) || 1;
        const v = map.get(name) || { qty: 0, revenue: 0 };
        v.qty += qty; v.revenue += (Number(i.price) || 0) * qty;
        map.set(name, v);
      }
      const rows = [...map.entries()].sort((a, b) => b[1].qty - a[1].qty);
      if (view === 'top_items') {
        const n = Math.max(1, Math.min(Number(limit) || 5, 10));
        return { items: rows.slice(0, n).map(([name, d]) => ({ name, qty: d.qty, revenue: m(d.revenue) })) };
      }
      if (!rows.length) return { found: false, query, message: `No sales found for "${query}".` };
      return {
        found: true, query,
        total_sold: rows.reduce((s, [, d]) => s + d.qty, 0),
        total_revenue: m(rows.reduce((s, [, d]) => s + d.revenue, 0)),
        breakdown: rows.slice(0, 25).map(([name, d]) => ({ name, qty_sold: d.qty, revenue: m(d.revenue) })),
      };
    }
    case 'hourly': {
      const map = new Map();
      for (const c of checks) {
        const h = venueHourOf(c.closed_at, clock);
        if (h == null) continue;
        const v = map.get(h) || { checks: 0, revenue: 0, covers: 0 };
        v.checks += 1; v.revenue += c.total; v.covers += c.covers;
        map.set(h, v);
      }
      const keys = [...map.keys()].sort((a, b) => a - b);
      const peak = keys.length ? keys.reduce((a, b) => (map.get(b).revenue > map.get(a).revenue ? b : a)) : null;
      return {
        ...(days > 1 ? { note: `Each hour adds up all ${days} days.` } : {}),
        hours: keys.map((h) => ({ hour: hourWords(h, currency), checks: map.get(h).checks, covers: map.get(h).covers, revenue: m(map.get(h).revenue) })),
        peak_hour: peak != null ? hourWords(peak, currency) : 'none', peak_revenue: m(peak != null ? map.get(peak).revenue : 0),
      };
    }
    case 'payments': {
      const map = new Map();
      for (const c of checks) {
        const v = map.get(c.method) || { count: 0, total: 0, tips: 0 };
        v.count += 1; v.total += c.total; v.tips += c.tip;
        map.set(c.method, v);
      }
      return {
        breakdown: [...map.entries()].map(([method, d]) => ({ method, checks: d.count, revenue: m(d.total), tips: d.tips > 0 ? m(d.tips) : null, avg_check: m(d.total / d.count) })),
        total_tips: m(sum((c) => c.tip)),
      };
    }
    case 'servers': {
      const map = new Map();
      for (const c of checks) {
        const v = map.get(c.server) || { checks: 0, covers: 0, revenue: 0 };
        v.checks += 1; v.covers += c.covers; v.revenue += c.total;
        map.set(c.server, v);
      }
      return {
        servers: [...map.entries()].sort((a, b) => b[1].revenue - a[1].revenue).slice(0, 30)
          .map(([server, d]) => ({ server, checks: d.checks, covers: d.covers, revenue: m(d.revenue), avg_check: m(d.revenue / d.checks) })),
      };
    }
    case 'covers': {
      const byServer = new Map(); const byHour = new Map();
      for (const c of checks) {
        byServer.set(c.server, (byServer.get(c.server) || 0) + c.covers);
        const h = venueHourOf(c.closed_at, clock);
        if (h != null) byHour.set(h, (byHour.get(h) || 0) + c.covers);
      }
      const total = sum((c) => c.covers);
      return {
        total_covers: total, checks: checks.length,
        average_spend_per_cover: m(total ? sum((c) => c.total) / total : 0),
        by_server: [...byServer.entries()].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([server, covers]) => ({ server, covers })),
        by_hour: [...byHour.keys()].sort((a, b) => a - b).map((h) => ({ hour: hourWords(h, currency), covers: byHour.get(h) })),
      };
    }
    default:
      return { error: `Unknown view "${view}". Use one of: ${DETAIL_VIEWS.join(', ')}.` };
  }
}

// ── what is happening now (manager-snapshot, made small) ─────────────────────────────────────

/** The few lines of a manager-snapshot answer the model needs: money today, tables, team, alerts. */
export function summariseNow(snap, nowMs = Date.now()) {
  if (!snap || snap.ok === false) return { error: 'The live view could not be read just now.' };
  const cur = snap.currency || snap.money?.currency || 'GBP';
  const m = (n) => moneyText(n, cur);
  const mo = snap.money;
  const floor = Array.isArray(snap.floor) ? snap.floor : [];
  const punches = Array.isArray(snap.team?.punches) ? snap.team.punches : [];
  const on = punches.filter((p) => p && p.inMs != null && p.outMs == null);
  const mins = (t) => (t != null ? Math.max(0, Math.round((nowMs - t) / 60000)) : null);
  const out = {
    venue: snap.venueName || null,
    business_day: mo?.businessDay || snap.today || null,
    money_today: mo ? {
      net_sales: m(mo.net), gross_sales: m(mo.gross), orders: mo.orders, average_check: m(mo.avgCheck), tips: m(mo.tips),
      refunds: m(mo.refunds), forecast: mo.forecast ? m(mo.forecast) : null, pct_of_forecast: mo.forecastPct ?? null,
      // 5.12.322: 'ai' when no forecast is set and the AI one stands in (say "the AI forecast"), else 'saved'
      forecast_source: mo.forecastSource ?? null,
      labour: m(mo.labour), labour_pct: mo.labourPct ?? null,
    } : null,
    open_tables: {
      count: floor.length,
      covers: floor.reduce((n, t) => n + (Number(t?.covers) || 0), 0),
      tables: floor.slice(0, 15).map((t) => ({ table: t.label, covers: t.covers ?? null, seated_minutes: mins(t.seatedAtMs), ordered: !!t.hasOrder, server: t.server || null })),
    },
    team_on_shift: {
      count: on.length,
      people: on.slice(0, 25).map((p) => ({ name: p.name, on_for_minutes: mins(p.inMs), on_break: !!p.breakOpen })),
    },
    alerts: {
      ops_alerts: snap.ops?.activeAlerts ?? 0,
      open_maintenance_jobs: snap.ops?.openMaintenance ?? 0,
      stock_alerts: (snap.stock?.alerts || []).slice(0, 5).map((a) => a.title || a.kind),
      deliveries_due: (snap.kitchen?.deliveries || []).length,
    },
  };
  if (mo?.demoLeftOut) out.demo_left_out = true;
  return out;
}

// ── who may see what ─────────────────────────────────────────────────────────────────────────

/** 'full' | 'view' | 'none' from Manager app flags (roleFlags) or a level word. */
export function levelOf(flags) {
  if (flags === 'full' || flags === 'view' || flags === 'none') return flags;
  if (!flags || !flags.reports_view) return 'none';
  return flags.reports_readonly ? 'view' : 'full';
}

/** A Back Office login's level by its role: owners, admins and managers see everything. */
export function levelForOfficeRole(role) {
  const r = String(role || '').toLowerCase();
  return ['owner', 'admin', 'super_admin', 'manager'].includes(r) ? 'full' : 'view';
}

export const NO_REPORTS_WORDS = 'Ask a manager: the AI assistant needs Reports access.';

/** The labour and profit keys a 'view' caller never receives. */
export const LABOUR_PROFIT_KEYS = Object.freeze([
  'labour', 'labour_cost', 'labour_pct', 'labour_pct_of_sales', 'labour_change_pct',
  'gross_profit', 'operating_profit',
]);

/** A result with every labour and profit figure taken out, at any depth (level 'view'); as is for 'full'. */
export function stripForLevel(result, level) {
  if (levelOf(level) === 'full') return result;
  const drop = new Set(LABOUR_PROFIT_KEYS);
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === 'object') {
      const o = {};
      for (const [k, x] of Object.entries(v)) if (!drop.has(k)) o[k] = walk(x);
      return o;
    }
    return v;
  };
  return walk(result);
}

// ── the tools ────────────────────────────────────────────────────────────────────────────────

const PERIOD_PROPS = {
  period: { type: 'string', enum: AI_PERIODS, description: 'Which days. Default today. Use custom with from/to (or date) for anything else.' },
  date: { type: 'string', description: 'One day, YYYY-MM-DD (e.g. "on 3 November" is the most recent 3 November up to today).' },
  from: { type: 'string', description: 'First day, YYYY-MM-DD (with period custom).' },
  to: { type: 'string', description: 'Last day, YYYY-MM-DD (with period custom).' },
};
const VENUE_PROP = { type: 'string', description: 'The venue id from list_venues. Leave it out when there is only one venue.' };

export const TOOL_NAMES = ['list_venues', 'get_sales_for_period', 'get_sales_detail', 'get_venue_now', 'get_device_health'];

/** The tools for a caller: everything for 'full', the same tools without labour or profit for 'view', none for 'none'. */
export function toolsFor(flags) {
  const level = levelOf(flags);
  if (level === 'none') return [];
  const money = level === 'full'
    ? 'net sales (after discounts and refunds, before VAT, tips and service), VAT, refunds, labour cost and labour % of sales, gross and operating profit, average, best and worst day, a day or month breakdown'
    : 'net sales (after discounts and refunds, before VAT, tips and service), VAT, refunds, average, best and worst day, a day or month breakdown';
  return [
    {
      name: 'list_venues',
      description: 'The venues this person can ask about: id, name, currency, and the business day today at each. Call it first when more than one venue may be meant.',
      input_schema: { type: 'object', properties: {}, required: [] },
    },
    {
      name: 'get_sales_for_period',
      description: `The Daily trading figures for any period, up to years: ${money}, and optionally a comparison with the period before or the same period last year. THE tool for "sales yesterday", "sales this year", "how did last month do", "are we up on last year". venue "all" gives every venue and a total per currency.`,
      input_schema: {
        type: 'object',
        properties: {
          venue: { type: 'string', description: 'A venue id from list_venues, or "all" for every venue. Leave it out for all venues.' },
          ...PERIOD_PROPS,
          compare: { type: 'string', enum: ['none', 'previous_period', 'same_period_last_year'], description: 'Also read this period to compare with. same_period_last_year for "vs last year", previous_period for "vs last week/month".' },
        },
        required: [],
      },
    },
    {
      name: 'get_sales_detail',
      description: 'Check by check detail for one venue over 31 days or less: summary (checks, revenue, covers, average check, tips, card, cash), top_items, item_search (how many of an item sold), hourly (busiest hours on the venue clock), payments (by method), servers (by server), covers.',
      input_schema: {
        type: 'object',
        properties: {
          venue: VENUE_PROP,
          view: { type: 'string', enum: DETAIL_VIEWS, description: 'Which detail.' },
          query: { type: 'string', description: 'With item_search: the item name or part of it (e.g. "latte").' },
          limit: { type: 'number', description: 'With top_items: how many (default 5, most 10).' },
          ...PERIOD_PROPS,
        },
        required: ['view'],
      },
    },
    {
      name: 'get_venue_now',
      description: 'What is happening at one venue right now: money taken today so far, open tables, team on shift, and alerts (ops, maintenance, stock, deliveries due).',
      input_schema: { type: 'object', properties: { venue: VENUE_PROP }, required: [] },
    },
    {
      // 5.12.226 (Device doctor): read only.
      name: 'get_device_health',
      description: 'Printers, POS and kitchen screens at one venue right now: is each printer printing (and stuck tickets), which screens are on and their app version, the network (UniFi) on the last check, and Device doctor fixes waiting for a Yes. THE tool for "is the kitchen printer OK?", "why is nothing printing?", "is the WiFi OK?".',
      input_schema: { type: 'object', properties: { venue: VENUE_PROP }, required: [] },
    },
  ];
}

/**
 * Which venues a tool call means, checked against the caller's allowed list. Never a venue that is
 * not on it. `allowAll`: 'all' (or no venue with several) means every allowed venue.
 * @returns {{ ok: true, ids: string[], all: boolean } | { ok: false, error: string }}
 */
export function pickVenues(arg, allowed, { allowAll = false, defaultId = null, names = {} } = {}) {
  const list = Array.isArray(allowed) ? allowed.filter(Boolean) : [];
  if (!list.length) return { ok: false, error: 'There is no venue to read.' };
  const a = typeof arg === 'string' ? arg.trim() : '';
  if (!a) {
    if (list.length === 1) return { ok: true, ids: [list[0]], all: false };
    if (defaultId && list.includes(defaultId)) return { ok: true, ids: [defaultId], all: false };
    if (allowAll) return { ok: true, ids: [...list], all: true };
    return { ok: false, error: 'Say which venue: call list_venues for the ids.' };
  }
  if (a.toLowerCase() === 'all') {
    if (!allowAll) return { ok: false, error: 'This needs one venue: call list_venues for the ids.' };
    return { ok: true, ids: [...list], all: list.length > 1 };
  }
  if (list.includes(a)) return { ok: true, ids: [a], all: false };
  // A name the model wrote instead of the id, matched only among the caller's own venues.
  const hit = list.filter((id) => String(names[id] || '').trim().toLowerCase() === a.toLowerCase());
  if (hit.length === 1) return { ok: true, ids: hit, all: false };
  return { ok: false, error: 'That venue is not one this person can see. Call list_venues for the ids.' };
}

// ── the prompt ───────────────────────────────────────────────────────────────────────────────

const US_WORDS = '"schedule", never "rota"; "time off" or "PTO", never "holiday"; "time off request", never "leave request"; "former employee", never "leaver"; "tip pool", never "tronc"; "labor"; "check", never "bill", for what a guest pays; "pickup" and "to go"; "sales tax", never "VAT". Write dates like Dec 16 and times like 4:30 PM';
/**
 * Which English the AI writes (5.12.311). Every venue in the US: US English and US words. Venues in two
 * countries: UK English, with the US words for an answer about a US venue. Otherwise the line it always had.
 */
export function aiEnglish(currencies = []) {
  const us = currencies.filter((c) => usWords(c)).length;
  if (!us) return { name: 'UK English', extra: [] };
  if (us === currencies.length) return { name: 'US English', extra: [`US WORDS: say ${US_WORDS}.`] };
  return { name: 'UK English', extra: [`US WORDS: when the answer is about a venue in USD, use US spelling and say ${US_WORDS}.`] };
}

/**
 * @param {{ venues: { id: string, name: string, currency: string, today: string }[], level: string,
 *           who?: string | null, focusId?: string | null }} a
 */
export function buildSystemPrompt({ venues = [], level = 'full', who = null, focusId = null, office = false, mayPropose = false, extraLines = [] } = {}) {
  const english = aiEnglish(venues.map((v) => v.currency));
  const focusCur = venues.find((v) => v.id === focusId)?.currency ?? (venues.every((v) => usWords(v.currency)) ? venues[0]?.currency : null);
  const lines = [
    `You are the ServOS AI assistant for a hospitality business (restaurants, bars, cafes), ${office ? 'in Back Office' : 'on the owner or manager\'s phone'}. You answer questions about sales, the menu and what is happening at their venues, using the tools.`,
    '',
    `HOW TO WRITE: ${english.name}. Short, plain words. Short answers: a line or two, or a few bullets. Never use em dashes or en dashes: use commas, colons, or "to". Say "POS", never "till". No emoji.`,
    '',
    'DATES: every sales tool takes a period (today, yesterday, this_week, last_week, this_month, last_month, last_7_days, last_30_days, this_year, last_year) or dates as YYYY-MM-DD. Days are each venue\'s business days. Always say which days a figure covers ("Last week, 1 to 7 Dec: ..."). Never say you can only see today.',
    'Totals over any period come from get_sales_for_period. Item, hour, payment, server and cover detail comes from get_sales_detail, 31 days or less; for longer give the totals and say the detail needs a shorter period.',
    'Money comes back already written in the venue\'s currency: repeat it as given. Never add amounts in different currencies together.',
    'Only state figures a tool gave you. If a tool says it could not read something, say so plainly; never guess a number.',
    mayPropose
      ? 'You read; the only changes you can offer are the three under CHANGES below.'
      : venueText('You can only read. You cannot change prices, the menu, the [[rota]] or anything else: say they can do that in Back Office.', focusCur),
    'For printers, POS screens and WiFi use get_device_health. A printer fix (a new address, reprinting tickets) is offered in Action items for a manager to say Yes to: you cannot do it yourself.',
  ];
  for (const l of [...english.extra, ...(extraLines || [])]) lines.push(l);
  if (levelOf(level) === 'view') lines.push('This person may not see labour cost, labour % or profit. If asked, say a manager can see those.');
  if (who) lines.push(`You are talking to ${who}.`);
  lines.push('', 'VENUES:');
  for (const v of venues) {
    lines.push(`- ${v.name} (id ${v.id}, ${v.currency}): today is ${weekdayName(v.today)} ${v.today}${v.id === focusId ? ', the venue this person is looking at' : ''}.`);
  }
  if (venues.length > 1) lines.push('With several venues, ask get_sales_for_period with venue "all" for the business as a whole, or name one venue.');
  return lines.join('\n');
}

// ── the conversation ─────────────────────────────────────────────────────────────────────────

export const MAX_MESSAGES = 20;
export const MAX_MESSAGE_CHARS = 4000;

/**
 * The phone's messages as plain text turns only: a phone never sends a tool result (so it cannot
 * hand the model made up figures). The last turn must be the person's question.
 * @returns {{ ok: true, messages: { role: string, content: string }[] } | { ok: false, error: string }}
 */
export function cleanMessages(messages) {
  if (!Array.isArray(messages)) return { ok: false, error: 'Send the conversation as a list of messages.' };
  const out = [];
  for (const msg of messages.slice(-MAX_MESSAGES)) {
    const role = msg?.role === 'assistant' ? 'assistant' : msg?.role === 'user' ? 'user' : null;
    const text = typeof msg?.content === 'string' ? msg.content.trim().slice(0, MAX_MESSAGE_CHARS) : '';
    if (!role || !text) continue;
    // Two turns from the same side in a row are joined (the API wants them to alternate).
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content += `\n\n${text}`;
    else out.push({ role, content: text });
  }
  while (out.length && out[0].role !== 'user') out.shift();
  if (!out.length || out[out.length - 1].role !== 'user') return { ok: false, error: 'Ask a question first.' };
  return { ok: true, messages: out };
}

export const ASSISTANT_MODEL = 'claude-sonnet-5';
export const ASSISTANT_MAX_TOKENS = 1500;
export const MAX_TOOL_ROUNDS = 6;
const TOOL_RESULT_CHARS = 40000;

const textOf = (content) => (Array.isArray(content) ? content : []).filter((b) => b?.type === 'text').map((b) => b.text).join('\n').trim();

/**
 * The agent loop. `call(body)` sends one request to the model and answers
 * { ok: true, data } or { ok: false, status, error, code? }; `runTool(name, input)` answers a
 * result object. Up to `maxRounds` rounds of tools, then one last call that must answer in words.
 * @returns {Promise<{ ok: true, reply: string, tools_used: string[] } | { ok: false, status: number, error: string, code?: string }>}
 */
export async function runAgent({ call, runTool, system, tools, messages, model = ASSISTANT_MODEL, maxTokens = ASSISTANT_MAX_TOKENS, maxRounds = MAX_TOOL_ROUNDS }) {
  const convo = [...messages];
  const used = [];
  for (let round = 0; round <= maxRounds; round += 1) {
    const last = round === maxRounds;
    const body = {
      model, max_tokens: maxTokens, system, messages: convo,
      ...(tools?.length ? { tools, ...(last ? { tool_choice: { type: 'none' } } : {}) } : {}),
    };
    const r = await call(body);
    if (!r?.ok) return { ok: false, status: r?.status || 502, error: r?.error || 'The assistant could not answer just now. Try again.', ...(r?.code ? { code: r.code } : {}) };
    const msg = r.data || {};
    const content = Array.isArray(msg.content) ? msg.content : [];
    const uses = content.filter((b) => b?.type === 'tool_use');
    if (msg.stop_reason !== 'tool_use' || !uses.length || last) {
      const reply = textOf(content) || 'I could not answer that. Try asking another way.';
      return { ok: true, reply, tools_used: used };
    }
    convo.push({ role: 'assistant', content });
    const results = await Promise.all(uses.map(async (u) => {
      used.push(u.name);
      let out;
      try { out = await runTool(u.name, u.input || {}); } catch { out = { error: 'That could not be read just now. Try again in a moment.' }; }
      let text = JSON.stringify(out ?? {});
      if (text.length > TOOL_RESULT_CHARS) text = `${text.slice(0, TOOL_RESULT_CHARS)} (cut short)`;
      return { type: 'tool_result', tool_use_id: u.id, content: text, ...(out?.error ? { is_error: true } : {}) };
    }));
    convo.push({ role: 'user', content: results });
  }
  return { ok: true, reply: 'I could not answer that. Try asking another way.', tools_used: used };
}
