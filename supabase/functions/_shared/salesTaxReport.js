// supabase/functions/_shared/salesTaxReport.js
//
// D4 (5.12.144): THE SALES TAX REPORT FOR FILING. For one site and a period (a month or a
// quarter, the way a state return is filed), each tax line the POS charged, by its name, place
// (the profile line's jurisdiction) and rate:
//   taxable sales, tax charged, refunds (taxable and tax given back), net, and the sales that
//   line did not tax (what a return calls exempt or non taxable for that tax).
// Plus the site's sales after discounts and before tax, the sales with no tax at all, and the
// tax per business day, so the report can be put beside the Daily Sales journal entries sent to
// QuickBooks (whose sales tax line is the same figure).
//
// One rule with the journal: a sale's tax is what the POS BOOKED (checkTenderParts, the same
// split the daily entry posts), never a recompute; a refund's tax comes off on the day of the
// refund (refundParts). The split of a sale's booked tax between its lines is read from the
// record the sale saved (tax_breakdown: legacy `breakdown` entries carry each line's taxable
// basis, `taxV2.lines` its name and place) and only used as weights, so the lines always add up
// to the booked tax exactly. A refund's tax is split over the sale's lines in the same shares.
//
// ServOS has never taken a sale with added-on tax at a live site (29 Nov 2026), so this is built
// to the record the tax engine writes, and checked by tests, not by a real return.
// Pure: no network. qbo-sales (action tax_report) reads the rows; src/lib/salesTaxReport.test.js drives it.

import { checkTenderParts, refundParts, taxContext, isVoidedCheck, MONEY_KINDS, allocate, checkTaxRecorded } from './accountingDay.js';

const pctOf = (rate) => Math.round(Number(rate) * 1e6) / 1e4;   // 0.0485 -> 4.85
const minor = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) : 0);
const sum = (list, f) => list.reduce((s, x) => s + f(x), 0);
export const UNSAVED_LINE = 'unsaved';

/**
 * The tax lines one sale saved: [{ key, name, place, rate (percent, null for a per unit levy),
 * mode ('added'|'included'|'per_unit'), taxable (minor units, null when not saved), weight }].
 * `weight` is the line's own tax as the engine worked it out (a share, not money).
 */
export function checkTaxLines(row) {
  const t = row?.tax_breakdown;
  if (!t || typeof t !== 'object') return [];
  const v2 = Array.isArray(t.taxV2?.lines) ? t.taxV2.lines.filter((l) => l && typeof l === 'object') : [];
  const bd = Array.isArray(t.breakdown) ? t.breakdown.filter((e) => e && typeof e === 'object') : [];
  const out = new Map();
  const put = (x) => {
    const key = [String(x.name || '').trim().toLowerCase(), String(x.place || '').trim().toLowerCase(), x.rate == null ? 'unit' : x.rate, x.mode].join('|');
    const had = out.get(key);
    if (had) { had.weight += x.weight; had.taxable = had.taxable == null || x.taxable == null ? null : had.taxable + x.taxable; return; }
    out.set(key, { ...x, key });
  };
  if (bd.length) {
    const used = new Set();
    for (const e of bd) {
      const r = e.rate && typeof e.rate === 'object' ? e.rate : null;
      const pct = r && r.rate != null && r.rate !== '' && Number.isFinite(Number(r.rate)) ? pctOf(r.rate) : null;
      // The named line: by id first, else by name and rate (a legacy rate line has its own id).
      let i = r?.id != null ? v2.findIndex((l, k) => !used.has(k) && String(l.lineId) === String(r.id)) : -1;
      if (i < 0) i = v2.findIndex((l, k) => !used.has(k) && String(l.name || '') === String(r?.name || e.name || '') && (l.rate == null ? pct == null : pctOf(l.rate) === pct));
      const line = i >= 0 ? v2[i] : null;
      if (i >= 0) used.add(i);
      const mode = !r ? 'per_unit' : String(r.type || 'inclusive').toLowerCase() === 'exclusive' ? 'added' : 'included';
      // `net` is the goods the line taxed: before its tax for added-on tax, without it for included tax.
      const taxable = e.net != null && Number.isFinite(Number(e.net)) ? minor(e.net) : null;
      put({ name: line?.name || r?.name || e.name || 'Sales tax', place: line?.jurisdiction || null, rate: pct, mode, taxable, weight: Math.max(0, Number(e.tax) || 0) });
    }
  } else {
    for (const l of v2) {
      const mode = l.rate == null ? 'per_unit' : l.mode === 'inclusive' ? 'included' : 'added';
      put({ name: l.name || 'Sales tax', place: l.jurisdiction || null, rate: l.rate == null ? null : pctOf(l.rate), mode, taxable: null, weight: Math.max(0, Number(l.amount) || 0) });
    }
  }
  return [...out.values()];
}

// A sale's money as the daily entry splits it, in minor units: tax booked, service, and the sales
// after discounts and before tax (what the customer paid with money for goods, less the tax).
// 5.12.153 (review): the tax BOOKED, as the daily entry books it. Where tax is included in prices
// (a VAT site) the entry posts only the tax on the money taken, never the tax inside loyalty or
// promo credit; where tax is added on (US) it posts both. The report used both everywhere.
const bookedTax = (parts, taxCtx) => sum(parts.filter((p) => taxCtx?.addedOn || MONEY_KINDS.has(p.kind)), (p) => p.tax);

function saleFigures(row, taxCtx) {
  const { parts } = checkTenderParts(row, taxCtx);
  const tax = bookedTax(parts, taxCtx);
  const service = sum(parts, (p) => p.service);
  const money = parts.filter((p) => MONEY_KINDS.has(p.kind));
  const goods = Math.max(0, sum(money, (p) => p.sales) - tax);
  return { tax, service, goods };
}

// Split `tax` (minor units) over a sale's lines; a line with no saved basis takes `fallbackTaxable`.
function lineShares(lines, tax, fallbackTaxable) {
  if (!lines.length) return [];
  let w = lines.map((l) => l.weight);
  if (!w.some((x) => x > 0)) w = lines.map((l) => Math.max(0, l.taxable ?? fallbackTaxable));
  const tx = allocate(tax, w);
  return lines.map((l, i) => ({ line: l, tax: tx[i], taxable: l.taxable ?? fallbackTaxable }));
}

/**
 * The report. saleRows: checks closed in the period; refundRows: checks carrying refunds (their
 * refunds are placed by refund time); window { fromMs, toMs }; days [{ ymd, fromMs, toMs }] the
 * business days of the period (for the per day tax); taxRates the site's rows. Demo checks are
 * left out by the caller. Money in minor units.
 */
export function salesTaxReport({ saleRows = [], refundRows = [], window, days = [], taxRates = [] }) {
  if (!window || !(window.toMs > window.fromMs)) throw new Error('Choose a period.');
  const taxCtx = taxContext(Array.isArray(taxRates) ? taxRates : []);
  const hasRates = taxCtx.rates.length > 0;
  const lines = new Map();
  const lineOf = (l) => {
    if (!lines.has(l.key)) lines.set(l.key, { key: l.key, name: l.name, place: l.place, rate: l.rate, mode: l.mode, taxable: 0, tax: 0, refundTaxable: 0, refundTax: 0, sales: 0, basisMissing: 0 });
    return lines.get(l.key);
  };
  const unsaved = { key: UNSAVED_LINE, name: 'Sales tax (the sale saved no tax lines)', place: null, rate: null, mode: 'added', taxable: null, weight: 1 };
  const dayList = [...days].sort((a, b) => a.fromMs - b.fromMs).map((d) => ({ ymd: d.ymd, fromMs: d.fromMs, toMs: d.toMs, salesTax: 0, refundTax: 0, sales: 0 }));
  const dayAt = (ms) => dayList.find((d) => ms >= d.fromMs && ms < d.toMs) || null;
  const sales = { count: 0, goods: 0, service: 0, tax: 0, noTax: 0 };
  const refunds = { count: 0, goods: 0, service: 0, tax: 0, noTax: 0 };
  const notRecorded = [];
  let unsavedCount = 0;
  const seen = new Set();

  for (const row of saleRows) {
    if (!row || seen.has(row.id)) continue;
    seen.add(row.id);
    const at = Date.parse(row.closed_at);
    if (!(at >= window.fromMs && at < window.toMs) || isVoidedCheck(row)) continue;
    const f = saleFigures(row, taxCtx);
    if (!f.goods && !f.service && !f.tax) continue;
    sales.count += 1; sales.goods += f.goods; sales.service += f.service; sales.tax += f.tax;
    const d = dayAt(at);
    if (d) { d.salesTax += f.tax; d.sales += f.goods + f.service; }
    if (!checkTaxRecorded(row) && f.goods > 0 && hasRates) notRecorded.push(row.ref || row.id);
    let ls = checkTaxLines(row);
    if (!ls.length && f.tax > 0) { ls = [unsaved]; unsavedCount += 1; }
    if (!ls.length) { sales.noTax += f.goods + f.service; continue; }
    for (const s of lineShares(ls, f.tax, f.goods + f.service)) {
      const L = lineOf(s.line);
      L.tax += s.tax; L.taxable += s.taxable;
      if (s.line.taxable == null) L.basisMissing += 1;
    }
  }

  const seenRefund = new Set();
  for (const row of refundRows) {
    if (!row || isVoidedCheck(row)) continue;
    (Array.isArray(row.refunds) ? row.refunds : []).forEach((entry, i) => {
      if (!entry || typeof entry !== 'object') return;
      const rid = `${row.id}:${entry.id || i}`;
      if (seenRefund.has(rid)) return;
      seenRefund.add(rid);
      const r = refundParts(entry, row, taxCtx);
      const at = r.atMs ?? Date.parse(row.closed_at);
      if (!(at >= window.fromMs && at < window.toMs) || r.skipped) return;
      const tax = bookedTax(r.parts, taxCtx);
      const service = sum(r.parts, (p) => p.service);
      const goods = Math.max(0, sum(r.parts.filter((p) => MONEY_KINDS.has(p.kind)), (p) => p.sales) - tax);
      if (!tax && !goods && !service) return;
      refunds.count += 1; refunds.goods += goods; refunds.service += service; refunds.tax += tax;
      const d = dayAt(at);
      if (d) { d.refundTax += tax; d.sales -= goods + service; }
      // The sale's own lines, in the shares the sale booked; its taxable sales in the share of tax given back.
      const sale = saleFigures(row, taxCtx);
      let ls = checkTaxLines(row);
      if (!ls.length && (tax > 0 || sale.tax > 0)) ls = [unsaved];
      if (!ls.length) { refunds.noTax += goods + service; return; }
      const back = sale.tax > 0 ? Math.min(1, tax / sale.tax) : (sale.goods + sale.service > 0 ? Math.min(1, (goods + service) / (sale.goods + sale.service)) : 1);
      for (const s of lineShares(ls, tax, sale.goods + sale.service)) {
        const L = lineOf(s.line);
        L.refundTax += s.tax;
        L.refundTaxable += Math.round(s.taxable * back);
      }
    });
  }

  const allSales = sales.goods + sales.service - refunds.goods - refunds.service;
  const lineRows = [...lines.values()].map((L) => {
    const netTaxable = L.taxable - L.refundTaxable;
    return { ...L, netTaxable, netTax: L.tax - L.refundTax, notTaxed: Math.max(0, allSales - netTaxable) };
  }).sort((a, b) => (a.key === UNSAVED_LINE) - (b.key === UNSAVED_LINE) || String(a.place || '').localeCompare(String(b.place || '')) || (b.rate ?? -1) - (a.rate ?? -1) || a.name.localeCompare(b.name));
  const netTax = sales.tax - refunds.tax;
  return {
    sales, refunds,
    totals: { sales: allSales, tax: netTax, noTax: sales.noTax - refunds.noTax },
    lines: lineRows,
    days: dayList.map(({ ymd, salesTax, refundTax, sales: s }) => ({ ymd, tax: salesTax - refundTax, sales: s })),
    notRecorded, unsavedCount,
    // The lines add up to the tax booked, by construction; a gap here is a bug, and is shown.
    check: { lines: sum(lineRows, (l) => l.netTax), booked: netTax, ok: sum(lineRows, (l) => l.netTax) === netTax },
    hasRates,
  };
}

/** Each day beside what was sent to QuickBooks: [{ ymd, tax, sent (minor or null), qboId, state }]. */
export function daysAgainstSent(days, sentRows) {
  const byDate = new Map((sentRows || []).filter((r) => r && r.status === 'ok' && r.qbo_id).map((r) => [String(r.ref_date), r]));
  return (days || []).map((d) => {
    const r = byDate.get(d.ymd);
    const sent = r && r.detail?.totals?.tax != null ? Math.round(Number(r.detail.totals.tax) * 100) : null;
    const state = !r ? (d.tax || d.sales ? 'not_sent' : 'nothing') : sent === d.tax ? 'same' : 'different';
    return { ymd: d.ymd, tax: d.tax, sales: d.sales, sent, qboId: r?.qbo_id || null, number: r?.detail?.number || null, state };
  });
}

/** The report as a CSV for the accountant (money in major units). */
export function salesTaxCsv(rep, { siteName = '', from = '', to = '', currency = '' } = {}) {
  const m = (v) => ((Number(v) || 0) / 100).toFixed(2);
  const rate = (l) => (l.rate == null ? 'per unit' : `${l.rate}%`);
  const rows = [
    ['Sales tax report', siteName, `${from} to ${to}`, currency], [],
    ['Sales after discounts, before tax', m(rep.totals.sales)],
    ['Sales with no tax', m(rep.totals.noTax)],
    ['Tax charged', m(rep.sales.tax)], ['Tax refunded', m(rep.refunds.tax)], ['Tax owed', m(rep.totals.tax)], [],
    ['Tax', 'Place', 'Rate', 'Taxable sales', 'Tax charged', 'Refunds taxable', 'Tax refunded', 'Net taxable sales', 'Net tax', 'Sales this tax did not cover'],
    ...rep.lines.map((l) => [l.name, l.place || '', rate(l), m(l.taxable), m(l.tax), m(l.refundTaxable), m(l.refundTax), m(l.netTaxable), m(l.netTax), m(l.notTaxed)]), [],
    ['Day', 'Sales', 'Tax', 'Sent to QuickBooks'],
    ...(rep.daysSent || rep.days).map((d) => [d.ymd, m(d.sales), m(d.tax), d.sent == null ? '' : m(d.sent)]),
  ];
  return rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n') + '\n';
}
