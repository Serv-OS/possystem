// src/lib/foodHall/hallRent.js: the BASIC food hall rent report (20 Dec 2026).
//
// Peter, 20 Dec 2026: the full vendor statement is parked until a food hall signs; "have
// something to show them where you can report on a basic percentage". So, per kitchen, for the
// dates picked: net sales x the kitchen's rent % (set by ServOS on the admin portal Food hall
// card) = rent, and what the kitchen keeps. A report only: no money moves.
//
// NET SALES here are the Daily trading figure: after discounts, voids and refunds, without tips,
// service charge or tax. A refund counts on the day it was MADE (the accounting day rule, as Daily
// trading and Xero do), so a closed month's rent never moves when an old sale is refunded later.
// From the day sums (report_day_sums): sales goods = `stats.net` + `stats.refundsItems` (the
// Business summary takes refunds off the sale's day; this adds them back), less the tax on those
// sales where prices INCLUDE it (UK VAT: GBP and EUR; `stats.tax` + `stats.refundsTax`), then less
// the refunds made that day without their tip, service or tax (`refundsMade`). Where the tax is
// ADDED on top (US sales tax: USD and CAD) the sales goods never held it. A gift card sold is money
// in, not sales: the day sums already leave it out.
//
// Money is added up in pence (integers) and each kitchen's rent is rounded to the penny once, on
// its period total, so the column adds up to the total shown. Currencies are never added together.
// Pure: no database here; the screen hands in the rules and the day rows.

const TAX_ADDED_ON_TOP = new Set(['USD', 'CAD']);

const pence = (v) => Math.round((Number(v) || 0) * 100);

/** Is the tax inside the sale price for this currency (true) or added on top (false)? */
export function taxInsidePrice(currency) {
  return !TAX_ADDED_ON_TOP.has(String(currency || '').toUpperCase());
}

/** A day row's net sales without tax, in pence (refunds on the day they were made). */
export function dayNetPence(row, currency = row?.currency) {
  const st = row?.stats || {};
  const rm = row?.refundsMade || {};
  const goods = pence(st.net) + pence(st.refundsItems);
  const salesTax = taxInsidePrice(currency) ? pence(st.tax) + pence(st.refundsTax) : 0;
  const refunded = pence(rm.amount) - pence(rm.tip) - pence(rm.service) - pence(rm.tax);
  return goods - salesTax - refunded;
}

/** A rent percent as a number, or null when not set or not usable. */
export function rentPercentOf(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

/**
 * The report.
 * @param {{ kitchens: Array<{ location_id: string, name?: string, rent_percent?: number|string|null, readable?: boolean }>,
 *           rows: Array<{ locationId: string, currency: string|null, stats: object, refundsMade: object }>,
 *           currencyOf?: Record<string, string|null> }} args
 *   currencyOf: each site's own currency (the site settings), used where a day row has none.
 *   A kitchen with readable false is one this login may not read: it is shown as such, never as
 *   "no sales", and left out of the totals.
 * @returns {{ lines: Array<{ id, name, currency, checks, netPence, percent, rentPence, keepsPence, days, blocked }>,
 *             totals: Array<{ currency, netPence, rentPence, keepsPence, checks }>, unset: number, blocked: number }}
 */
export function buildRentReport({ kitchens = [], rows = [], currencyOf = {} } = {}) {
  const curOf = (id, rowCur) => {
    const c = rowCur || currencyOf?.[id] || null;
    return c ? String(c).toUpperCase() : null;
  };
  const byId = new Map();
  for (const r of Array.isArray(rows) ? rows : []) {
    const id = String(r?.locationId || '');
    if (!id) continue;
    const cur = curOf(id, r?.currency);
    const a = byId.get(id) || { netPence: 0, checks: 0, days: 0, currency: null };
    a.netPence += dayNetPence(r, cur);
    a.checks += Number(r?.stats?.count) || 0;
    a.days += 1;
    a.currency = a.currency || cur;
    byId.set(id, a);
  }
  const lines = [];
  let unset = 0;
  let blocked = 0;
  for (const k of Array.isArray(kitchens) ? kitchens : []) {
    if (!k?.location_id) continue;
    const id = String(k.location_id);
    const percent = rentPercentOf(k.rent_percent);
    if (k.readable === false) {
      blocked += 1;
      lines.push({ id, name: k.name || 'Kitchen', currency: curOf(id, null), checks: 0, days: 0, netPence: 0, percent, rentPence: 0, keepsPence: 0, blocked: true });
      continue;
    }
    const a = byId.get(id) || { netPence: 0, checks: 0, days: 0, currency: curOf(id, null) };
    if (percent === null) unset += 1;
    // Rent on a period with more refunds than sales is nil, never negative.
    const rentPence = percent === null ? 0 : Math.max(0, Math.round((a.netPence * percent) / 100));
    lines.push({
      id, name: k.name || 'Kitchen', currency: a.currency, checks: a.checks, days: a.days,
      netPence: a.netPence, percent, rentPence, keepsPence: a.netPence - rentPence, blocked: false,
    });
  }
  const totalsBy = new Map();
  for (const l of lines) {
    if (l.blocked || !l.currency || !l.days) continue;   // not readable, or no sales in the period
    const t = totalsBy.get(l.currency) || { currency: l.currency, netPence: 0, rentPence: 0, keepsPence: 0, checks: 0 };
    t.netPence += l.netPence; t.rentPence += l.rentPence; t.keepsPence += l.keepsPence; t.checks += l.checks;
    totalsBy.set(l.currency, t);
  }
  return { lines, totals: [...totalsBy.values()], unset, blocked };
}

const csvCell = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const money = (p) => (p / 100).toFixed(2);

/** The report as CSV text: one row per kitchen, then a total row per currency. */
export function rentReportCsv(report, { from = '', to = '' } = {}) {
  const out = [['Kitchen', 'From', 'To', 'Currency', 'Checks', 'Net sales', 'Rent %', 'Rent', 'Kitchen keeps']];
  for (const l of report?.lines || []) {
    if (l.blocked) { out.push([l.name, from, to, l.currency || '', 'No access', '', l.percent === null ? '' : l.percent, '', '']); continue; }
    out.push([l.name, from, to, l.currency || '', l.checks, money(l.netPence), l.percent === null ? '' : l.percent, money(l.rentPence), money(l.keepsPence)]);
  }
  for (const t of report?.totals || []) {
    out.push(['Total', from, to, t.currency, t.checks, money(t.netPence), '', money(t.rentPence), money(t.keepsPence)]);
  }
  return out.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
}

/** The quick date ranges, as business days (YYYY-MM-DD), from today's business day. Weeks start Monday. */
export function rentRanges(today) {
  const d = new Date(`${today}T12:00:00Z`);
  if (!Number.isFinite(d.getTime())) return [];
  const ymd = (x) => x.toISOString().slice(0, 10);
  const add = (x, n) => { const y = new Date(x); y.setUTCDate(y.getUTCDate() + n); return y; };
  const dow = (d.getUTCDay() + 6) % 7;   // Monday 0
  const weekStart = add(d, -dow);
  const monthStart = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1, 12));
  const lastMonthEnd = add(monthStart, -1);
  const lastMonthStart = new Date(Date.UTC(lastMonthEnd.getUTCFullYear(), lastMonthEnd.getUTCMonth(), 1, 12));
  return [
    { id: 'this_week', label: 'This week', from: ymd(weekStart), to: ymd(d) },
    { id: 'last_week', label: 'Last week', from: ymd(add(weekStart, -7)), to: ymd(add(weekStart, -1)) },
    { id: 'this_month', label: 'This month', from: ymd(monthStart), to: ymd(d) },
    { id: 'last_month', label: 'Last month', from: ymd(lastMonthStart), to: ymd(lastMonthEnd) },
  ];
}
