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
// Money is added up in pence (integers). Currencies are never added together.
// Pure: no database here; the screen hands in the rules and the day rows.
//
// 31 Dec 2026 (5.12.355): the rent is now also the hall OFFICE SITE's takings, everywhere, and is
// posted to Xero and QuickBooks day by day. So it is worked out ONE way, in the database
// (20270215a, food_hall_rent_days): each kitchen's rent is worked out DAY BY DAY (that day's net x
// the % that day, rounded to the penny, never below 0) and a period's rent is the sum of its days,
// so the report, the office site's takings and the accounts agree to the penny. The rent % is
// dated (food_hall_rent_rates): changing it never reprices a day already gone. The report reads
// the database's days (buildRentReportFromDays); before that SQL runs it works out the same days
// here from the day sums with the one % on the admin card (buildRentReport), the same rule.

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

/** One day's rent in pence: net x percent, rounded to the penny, never below 0 (the database's rule). */
export function dayRentPence(netPence, percent) {
  const p = rentPercentOf(percent);
  if (p === null) return 0;
  return Math.max(0, Math.round((Number(netPence) * p) / 100));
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
  const pctOf = new Map((Array.isArray(kitchens) ? kitchens : []).map((k) => [String(k?.location_id || ''), rentPercentOf(k?.rent_percent)]));
  for (const r of Array.isArray(rows) ? rows : []) {
    const id = String(r?.locationId || '');
    if (!id) continue;
    const cur = curOf(id, r?.currency);
    const a = byId.get(id) || { netPence: 0, rentPence: 0, checks: 0, days: 0, currency: null };
    const net = dayNetPence(r, cur);
    a.netPence += net;
    a.rentPence += dayRentPence(net, pctOf.get(id));   // day by day, as the database works it out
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
    const a = byId.get(id) || { netPence: 0, rentPence: 0, checks: 0, days: 0, currency: curOf(id, null) };
    if (percent === null) unset += 1;
    // Each day's rent is never negative: a day with more refunds than sales pays none.
    const rentPence = percent === null ? 0 : a.rentPence;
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

/**
 * The report from the database's rent days (food_hall_rent_days, 20270215a): one row per kitchen per
 * business day with its net (null where this login cannot open the kitchen), the % that day and the
 * rent. The kitchen list (names, and the % on the admin card for a kitchen with no sales) comes
 * from food_hall_rent_rules as before.
 *   percent         the % on the last day with sales in the dates (else the admin card's)
 *   percentChanged  true when the % was not the same on every day
 * A kitchen this login cannot open shows nothing of its own (the database sends none of it: review
 * 31 Dec): no checks, sales, % or rent, and it is in no total (blocked counts them). The office
 * site's own takings are read from food_hall_office_rent.
 */
export function buildRentReportFromDays({ kitchens = [], days = [], currencyOf = {} } = {}) {
  const byId = new Map();
  for (const d of Array.isArray(days) ? days : []) {
    const id = String(d?.location_id || '');
    if (!id) continue;
    const a = byId.get(id) || { netPence: 0, rentPence: 0, checks: 0, days: 0, currency: null, readable: true, lastDay: '', percent: null, percents: new Set() };
    if (d.readable === false) a.readable = false;
    a.netPence += Number(d.net_pence) || 0;
    a.rentPence += Number(d.rent_pence) || 0;
    a.checks += Number(d.checks) || 0;
    a.days += 1;
    a.currency = a.currency || (d.currency ? String(d.currency).toUpperCase() : null);
    const pct = rentPercentOf(d.rent_percent);
    a.percents.add(pct);
    if (String(d.business_day) >= a.lastDay) { a.lastDay = String(d.business_day); a.percent = pct; }
    byId.set(id, a);
  }
  const lines = [];
  let unset = 0, blocked = 0;
  for (const k of Array.isArray(kitchens) ? kitchens : []) {
    if (!k?.location_id) continue;
    const id = String(k.location_id);
    const a = byId.get(id);
    const currency = a?.currency || (currencyOf?.[id] ? String(currencyOf[id]).toUpperCase() : null);
    const isBlocked = k.readable === false || (a && !a.readable);
    const percent = isBlocked ? null : a ? a.percent : rentPercentOf(k.rent_percent);
    if (isBlocked) blocked += 1;
    if (percent === null && !isBlocked) unset += 1;
    lines.push({
      id, name: k.name || 'Kitchen', currency, checks: isBlocked ? 0 : (a?.checks || 0), days: a?.days || 0,
      netPence: isBlocked ? 0 : (a?.netPence || 0), percent, percentChanged: !isBlocked && !!a && a.percents.size > 1,
      rentPence: isBlocked ? 0 : (a?.rentPence || 0), keepsPence: isBlocked ? 0 : (a?.netPence || 0) - (a?.rentPence || 0), blocked: !!isBlocked,
    });
  }
  const totalsBy = new Map();
  for (const l of lines) {
    if (!l.currency || !l.days || l.blocked) continue;
    const t = totalsBy.get(l.currency) || { currency: l.currency, netPence: 0, rentPence: 0, keepsPence: 0, checks: 0 };
    t.rentPence += l.rentPence; t.netPence += l.netPence; t.keepsPence += l.keepsPence; t.checks += l.checks;
    totalsBy.set(l.currency, t);
  }
  return { lines, totals: [...totalsBy.values()], unset, blocked, fromDays: true };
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
    // A blocked kitchen: no sales and no rent; its % only where the admin card's rule gave it (never from the rent days).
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
