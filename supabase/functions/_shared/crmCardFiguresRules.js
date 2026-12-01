// _shared/crmCardFiguresRules.js: each venue's card money for one month, for the
// ServOS CRM (v5.12.181, 1 Dec 2026).
//
// Peter: "the card rates we charge each customer and our costs ... it needs to
// pull from Adyen so we can get accurate figures at any time." Every Adyen
// payment is already stored in platform adyen_payments by the Adyen webhooks
// and settlement reports: amount, the venue's fee from its rate card
// (commission_minor) and Adyen's own cost (fee_minor: interchange, scheme fees
// and Adyen's markup, from the settlement report). FranPOS's buy margin is not
// in Adyen's report, so it comes from the buy rate on file
// (platform_settings.adyen_reseller_buy_percent / _fixed_minor).
//
// Per venue code and currency, all in minor units, never added across currencies:
//   payments, volume, refunded, venue_fees, adyen_cost_known (payments the
//   settlement report has covered), costed (how many), adyen_cost (known plus an
//   estimate for the rest at the same cost per pound), franpos, servos_keeps.
//
// PURE: node tests load it and the edge function imports it under Deno.

const r = (n) => Math.round(Number(n) || 0);

/** The FranPOS buy rate that governed a month: the latest rate history entry
 *  starting on or before it, else the flat columns. Fixed fee per currency. */
export function buyRateFor(month, settings = {}) {
  const hist = Array.isArray(settings?.adyen_reseller_rate_history) ? settings.adyen_reseller_rate_history : [];
  const entry = hist.filter((h) => typeof h?.from_month === 'string' && h.from_month <= month).sort((a, b) => (a.from_month < b.from_month ? 1 : -1))[0];
  const percent = Number(entry?.percent ?? settings?.adyen_reseller_buy_percent ?? 0.10);
  const fixedMinor = Number(entry?.fixed_minor ?? settings?.adyen_reseller_buy_fixed_minor ?? 5);
  return { percent, fixedMinor, fixedByCurrency: entry?.fixed_minor_by_currency || null, from_month: entry?.from_month || null };
}

/** A payment of a ServOS CRM invoice or card set up (merchant reference inv-,
 *  card- or quote-), taken on the same Adyen account: money paid TO ServOS by a
 *  customer, never a venue's sale, so it is kept out of venue card figures
 *  (v5.12.186: two November invoice payments, £6,115, showed as a venue with
 *  £265.75 of Adyen cost and no fees). */
export function isServosBillingPayment(p) {
  return /^(inv|card|quote)-/i.test(String(p?.merchant_reference || ''));
}

/** Those payments per currency: { GBP: { payments, volume, adyen_cost } } (minor units). */
export function servosBillingSummary(rows) {
  const out = {};
  for (const p of rows || []) {
    if (!isServosBillingPayment(p) || p.success === false) continue;
    const c = String(p.currency || 'GBP').toUpperCase();
    const t = out[c] || (out[c] = { payments: 0, volume: 0, adyen_cost: 0 });
    t.payments += 1; t.volume += r(p.amount_minor); t.adyen_cost += r(p.fee_minor);
  }
  return out;
}

/** Sum one month of payment rows. buy = { percent, fixedMinor, fixedByCurrency? } (0.10 means 0.10%). */
export function cardFigures(rows, buy = {}) {
  const pct = Number(buy.percent ?? 0.10) / 100;
  const fixedFor = (cur) => Number(buy.fixedByCurrency?.[cur] ?? buy.fixedMinor ?? 0);
  const by = new Map();
  for (const p of rows || []) {
    if (!p || p.success === false || isServosBillingPayment(p)) continue;
    const code = String(p.store || '').trim().toUpperCase() || 'NO VENUE';
    const cur = String(p.currency || 'GBP').toUpperCase();
    const k = `${code}|${cur}`;
    const v = by.get(k) || { venue_code: code, currency: cur, payments: 0, volume: 0, refunded: 0, venue_fees: 0, adyen_cost_known: 0, costed: 0, costed_volume: 0, by_type: {} };
    // Per card type and channel, so the CRM can price the month at its own rates.
    const tk = `${p.rate_category || 'unknown'}|${p.channel || 'unknown'}`;
    const bt = v.by_type[tk] || (v.by_type[tk] = { payments: 0, volume: 0, venue_fees: 0 });
    bt.payments += 1; bt.volume += r(p.amount_minor); bt.venue_fees += r(p.commission_minor);
    v.payments += 1;
    v.volume += r(p.amount_minor);
    v.refunded += r(p.amount_refunded_minor);
    v.venue_fees += r(p.commission_minor);
    if (p.fee_minor != null) { v.adyen_cost_known += r(p.fee_minor); v.costed += 1; v.costed_volume += r(p.amount_minor); }
    by.set(k, v);
  }
  return [...by.values()].map((v) => {
    const uncosted = v.volume - v.costed_volume;
    const est = v.costed_volume > 0 ? Math.round((v.adyen_cost_known / v.costed_volume) * uncosted) : 0;
    const adyen_cost = v.adyen_cost_known + est;
    const franpos = Math.round(v.volume * pct + v.payments * fixedFor(v.currency));
    const { costed_volume, ...out } = v;
    return { ...out, adyen_cost, adyen_cost_estimated: v.costed < v.payments, franpos, servos_keeps: v.venue_fees - adyen_cost - franpos };
  }).sort((a, b) => b.volume - a.volume);
}

/** "2026-11" -> [start, end) ISO strings in UTC. null when not a month. */
export function monthRange(month) {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month || ''));
  if (!m) return null;
  const y = Number(m[1]), mo = Number(m[2]);
  if (mo < 1 || mo > 12) return null;
  const start = new Date(Date.UTC(y, mo - 1, 1)), end = new Date(Date.UTC(y, mo, 1));
  return [start.toISOString(), end.toISOString()];
}
