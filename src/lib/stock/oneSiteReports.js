// src/lib/stock/oneSiteReports.js
//
// 5.12.318 (every function for every company, one site or many): the words and the small shape rules
// that make Reports > Stock and GP, the counts and the Overview read right for a company with ONE site.
// One set of screens: nothing here hides a figure. It leaves out what only a second site can fill (a
// Site column, a By site tab, the best and worst site) and says the rest without naming sites.
//
// Pure: no React, no database. oneSetOfScreens.reports.test.js drives it. A company with two or more
// sites never reaches any of it: every screen asks useOneSite() (reports/_stockKit.jsx) first.

/** The columns that only compare or name sites: a one site report never draws them. */
export const SITE_ONLY_COLUMNS = Object.freeze([
  'site', 'sites', '_sites', 'kitchen', 'from_site', 'to_site',
  '_best', 'best_gap', '_worst', 'worst_gap', '_counted_at', '_low_site', '_high_site',
]);

/** Columns without the ones only a second site can fill, and without any extra keys named. */
export function oneSiteColumns(columns, drop = []) {
  const gone = new Set([...SITE_ONLY_COLUMNS, ...(drop || [])]);
  return (columns || []).filter((c) => c && c.key && !gone.has(c.key));
}

/**
 * A report's tabs for one site: no 'By site' tab (id 'site'), and the words in `labels` in place of any
 * that name sites. The first one left is the tab the report opens on.
 */
export function oneSiteTabs(tabs, labels = {}, drop = ['site']) {
  return (tabs || []).filter((t) => t && !drop.includes(t.id)).map((t) => (labels[t.id] ? { ...t, label: labels[t.id] } : t));
}

/**
 * The totals row a one site report shows: the site's own (it says Counted or Estimated), else the
 * company row of its currency (the same figures). Null when nothing came back.
 */
export function oneSiteRow(totals) {
  const rows = (Array.isArray(totals) ? totals : []).filter((r) => r && typeof r === 'object');
  return rows.find((r) => r.location_id != null && r.location_id !== '') || rows[0] || null;
}

/** The totals rows a one site file holds: the site's own, never the same figures again as a company row. */
export function oneSiteTotals(totals) {
  const rows = (Array.isArray(totals) ? totals : []).filter((r) => r && typeof r === 'object');
  const own = rows.filter((r) => r.location_id != null && r.location_id !== '');
  return own.length ? own : rows;
}

// ── the Catalog and the report titles ────────────────────────────────────────────────────────────

/** The category line and each report's words for one site; a report not listed keeps its own words. */
export const ONE_SITE_CATEGORY = 'Stock value, GP, the gap, waste, purchases and counts, by business day.';
export const ONE_SITE_REPORTS = Object.freeze({
  stock_home: Object.freeze({ label: 'Stock dashboard', desc: 'Cards, key items, what needs attention and every report' }),
  stock_value: Object.freeze({ desc: 'Any past date, by category or area' }),
  stock_gap: Object.freeze({ desc: 'What went missing, item by item' }),
  stock_product_gp: Object.freeze({ desc: 'Every product sold, its plate cost and GP' }),
  stock_purchases: Object.freeze({ desc: 'By supplier and category, each order, reliability' }),
  stock_prices: Object.freeze({ desc: 'What you paid, price rises, overcharges and credits' }),
  stock_off_contract: Object.freeze({ desc: 'Other suppliers, shop buys and lines over the agreed price' }),
  stock_budget: Object.freeze({ desc: 'Week by week' }),
  stock_transfers: Object.freeze({ label: 'Transfers between areas', desc: 'Cellar to fridge, store to bar' }),
  stock_days_on_hand: Object.freeze({ desc: 'How long your stock lasts and what is not moving' }),
  stock_setup_health: Object.freeze({ desc: 'Sales with no recipe, items with no supplier' }),
  stock_allergens: Object.freeze({ desc: 'Every product on your menu' }),
});

/** { label, desc } of a report tile for this company. */
export function reportWords(report, one = false) {
  const o = one && report ? ONE_SITE_REPORTS[report.id] : null;
  return { label: o?.label || report?.label || report?.id || '', desc: o?.desc || report?.desc || '' };
}

// ── words the database sends ─────────────────────────────────────────────────────────────────────

const SAID = Object.freeze([
  [/Lock the month at every site of a legal company before its closing stock journal goes to Xero\./g, 'Lock the month before its closing stock journal goes to Xero.'],
  [/Lock the month at every site first\./g, 'Lock the month first.'],
  [/Not allowed: this is set by head office\./g, 'Only the owner can do this. Ask the owner.'],
  [/Only head office sends the closing stock journal\./g, 'Only the owner sends the closing stock journal. Ask the owner.'],
  [/Site out of step\. Fix\./g, 'Some items no longer match their records.'],
  [/\btill links differ from the company list\b/g, 'POS links differ from their records'],
  [/\bdiffer from the company list\b/g, 'differ from their records'],
  [/^Everything matches the company list\./g, 'Everything matches its records.'],
  [/Sent out and received in are the stock ledger's transfers, at each site's cost\./g, "Transfers are the stock ledger's, at cost."],
  [/No central kitchen in these sites\./g, ''],
  [/\binvoices need a site\b/g, 'invoices waiting in the inbox'],
  [/\bhead office\b/gi, 'the owner'],
  [/^1 (order|count|transfer|invoice|price)s\b/g, '1 $1'],
  [/^1 deliveries\b/g, '1 delivery'],
]);
const escaped = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * A line the database wrote (a report note, an alert, a refusal) as a one site company reads it: no
 * head office, no 'every site', and not the site's own name at the end of every line. Any other line
 * comes back as it was. siteName: the one site's name, when it is known.
 */
export function oneSiteText(text, siteName = null) {
  if (typeof text !== 'string' || !text) return text;
  let out = SAID.reduce((t, [from, to]) => t.replace(from, to), text);
  const name = String(siteName ?? '').trim();
  if (name.length > 1) {
    const n = escaped(name);
    out = out.replace(new RegExp(`^${n} missed the order by time\\b`), 'Missed the order by time')
      .replace(new RegExp(` at ${n}(?=$|[.,: ])`, 'g'), '');
  }
  return out.trim();
}

// ── Inventory > Overview ─────────────────────────────────────────────────────────────────────────

const count = (v) => Math.max(0, Math.trunc(Number(v) || 0));

/**
 * What stock_needs_attention says about the ONE site of a company, as the lines its Overview shows in
 * Needs attention: [{ key, words, sub, route, focus }]. A many sites company reads these on All sites;
 * a one site company has no All sites page, so they sit with the checks its Overview already makes.
 * Left out: below zero, no price and counts ready, which that page works out and shows itself.
 * answer: { rows: [<the site's row>], alerts: [...] }.
 */
export function oneSiteAttention(answer, siteName = null) {
  const row = (Array.isArray(answer?.rows) ? answer.rows : [])[0] || null;
  const alerts = (Array.isArray(answer?.alerts) ? answer.alerts : []).filter((a) => a && a.route && a.words);
  const out = alerts.map((a, i) => ({ key: `${a.kind}:${i}`, words: oneSiteText(a.words, siteName), sub: '', route: a.route, focus: a.focus ?? null }));
  if (row) {
    const overdue = count(row.orders_overdue);
    if (overdue && !alerts.some((a) => a.kind === 'deliveries_overdue')) {
      out.push({ key: 'orders_overdue', words: `${overdue} order${overdue === 1 ? '' : 's'} overdue`, sub: 'the delivery day has gone and nothing was received', route: 'purchase-orders', focus: null });
    }
    const below = count(row.below_reorder);
    if (below) out.push({ key: 'below_reorder', words: `${below} item${below === 1 ? '' : 's'} below the reorder level`, sub: 'time to order', route: 'order-pad', focus: null });
    const failed = count(row.queue_failed);
    if (failed) out.push({ key: 'queue_failed', words: `${failed} save${failed === 1 ? '' : 's'} did not finish this week`, sub: 'open the item and save it again', route: 'stock-items', focus: null });
  }
  return out;
}

/** How many things the nightly check found out of step with their records at the one site (0 for none). */
export function oneSiteOutOfStep(answer) {
  const h = (Array.isArray(answer?.rows) ? answer.rows : [])[0]?.health;
  return h ? count(h.planned_writes) + count(h.recipe_planned_writes) : 0;
}
