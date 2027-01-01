// src/lib/aiPeriod.js
//
// 5.12.223 (AI Wave 1): the dates the AI assistant asks about. Peter, 7 Dec 2026: "you told me to
// ask yesterday and it cant do that". Every sales tool only read TODAY. Now each takes a period
// ("yesterday", "last_month", "this_year") or two dates, and this file turns that into venue
// business days on the VENUE's clock (the same days Sales summary and Daily trading use:
// getPeriodRange in reports/_filters.js), never the laptop's.
//
// PURE apart from getPeriodRange's clock maths: node --test drives it with a fixed "now".

import { getPeriodRange, venueRange } from '../backoffice/sections/reports/_filters.js';

/** The periods the assistant may name. Anything else needs from/to dates. */
export const AI_PERIODS = [
  'today', 'yesterday', 'this_week', 'last_week', 'this_month', 'last_month',
  'last_7_days', 'last_30_days', 'this_year', 'last_year', 'custom',
];

const REPORT_ID = {
  today: 'today', yesterday: 'yesterday', this_week: 'this-week', last_week: 'last-week',
  this_month: 'this-month', last_month: 'last-month', last_7_days: 'last-7', last_30_days: 'last-30',
};

const LABEL = {
  today: 'today', yesterday: 'yesterday', this_week: 'this week', last_week: 'last week',
  this_month: 'this month', last_month: 'last month', last_7_days: 'the last 7 days',
  last_30_days: 'the last 30 days', this_year: 'this year so far', last_year: 'last year',
};

const isYmd = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

export function addDays(ymd, n) {
  const d = new Date(`${ymd}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function dayCount(fromDay, toDay) {
  return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / 86400000) + 1;
}

/** True when the input asks for anything other than today (the tools' old, unchanged path). */
export function asksForPeriod(input) {
  const p = input?.period;
  return !!((p && p !== 'today') || input?.from || input?.to || input?.date);
}

/**
 * Turn the assistant's words into venue business days.
 * @param {{ period?: string, from?: string, to?: string, date?: string }} input
 * @param {object} config  getLocationConfig(): { timezone, businessDayStart, weekStart }
 * @returns {{ ok: true, fromDay, toDay, from: Date, to: Date, days: number, label: string, today: string }
 *          | { ok: false, error: string }}
 */
export function resolvePeriod(input = {}, config = {}, nowMs = Date.now()) {
  const today = getPeriodRange('today', null, config, nowMs).fromDay;
  let period = input.period || (input.date || input.from || input.to ? 'custom' : 'today');
  let fromDay; let toDay; let label;

  if (input.date && !input.from && !input.to) { input = { ...input, from: input.date, to: input.date }; period = 'custom'; }

  if (REPORT_ID[period]) {
    const r = getPeriodRange(REPORT_ID[period], null, config, nowMs);
    fromDay = r.fromDay; toDay = r.toDay; label = LABEL[period];
  } else if (period === 'this_year') {
    fromDay = `${today.slice(0, 4)}-01-01`; toDay = today; label = LABEL.this_year;
  } else if (period === 'last_year') {
    const y = Number(today.slice(0, 4)) - 1;
    fromDay = `${y}-01-01`; toDay = `${y}-12-31`; label = LABEL.last_year;
  } else if (period === 'custom') {
    const f = input.from || input.to; const t = input.to || input.from;
    if (!isYmd(f) || !isYmd(t)) return { ok: false, error: 'Give the dates as YYYY-MM-DD.' };
    fromDay = f <= t ? f : t; toDay = f <= t ? t : f;
    label = fromDay === toDay ? fromDay : `${fromDay} to ${toDay}`;
  } else {
    return { ok: false, error: `Unknown period "${period}". Use one of: ${AI_PERIODS.join(', ')}.` };
  }

  if (fromDay > today) return { ok: false, error: `${fromDay} has not happened yet (today is ${today}).` };
  if (toDay > today) toDay = today;
  const w = venueRange({ fromDay, toDay }, config);
  if (!w) return { ok: false, error: 'Those dates could not be read.' };
  return { ok: true, fromDay, toDay, from: w.from, to: w.to, days: dayCount(fromDay, toDay), label, today };
}

/**
 * The period to compare with: the same length straight before, or the same dates a year earlier.
 * A year earlier keeps the weekday when the period is a week or less (Mon 1 Dec vs Mon 2 Dec),
 * the calendar dates otherwise (this month vs the same month last year).
 */
export function comparePeriod(range, mode = 'previous_period', config = {}) {
  let fromDay; let toDay; let label;
  if (mode === 'same_period_last_year') {
    const shift = range.days <= 7 ? -364 : null;
    const back = (d) => (shift != null ? addDays(d, shift) : `${Number(d.slice(0, 4)) - 1}${d.slice(4)}`.replace(/-02-29$/, '-02-28'));
    fromDay = back(range.fromDay); toDay = back(range.toDay); label = 'the same period last year';
  } else {
    toDay = addDays(range.fromDay, -1); fromDay = addDays(toDay, -(range.days - 1)); label = 'the period before';
  }
  const w = venueRange({ fromDay, toDay }, config);
  if (!w) return null;
  return { ok: true, fromDay, toDay, from: w.from, to: w.to, days: dayCount(fromDay, toDay), label: `${label} (${fromDay} to ${toDay})` };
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

/**
 * Sum the trading-report answers for the pieces of one range.
 * @param {Array<{ rows: object[] }>} parts
 */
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
    labour: labour,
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

/** Day rows for a short range, month rows for a long one (a year of days is too much to read out). */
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

/**
 * One shape for a check, whether it came from closed_checks (snake_case) or the store/loader
 * (camelCase), so every tool counts the same way.
 */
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
