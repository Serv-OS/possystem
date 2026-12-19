// _shared/crmCardCostsRules.js: what one card payment REALLY costs ServOS, per
// card type, worked out from Adyen's own settlement reports (19 Dec 2026).
//
// Peter: "we need to be able to factor in real data and all these fees to be
// able to actually do real quotes on what we can do". The CRM priced quotes on
// typed costs (interchange + 0.10% + 3p) that left out Visa and Mastercard's
// scheme fees and Adyen's own fee per payment, and used 3p where the signed
// FranPOS agreement (8 Dec 2026, Schedule 1) says 2p.
//
// Under that agreement a payment costs:
//   "Interchange" (clause 1, 4.4): interchange + per payment scheme fees +
//     Adyen's per payment fee (the settlement report's "markup" column), all at
//     cost, read here from adyen_payments.fee_breakdown;
//   plus FranPOS's Buy Rate Margin: 0.10% + 2p GBP (5c USD and EUR), from the
//     buy rate on file (buyRateFor in crmCardFiguresRules.js).
//
// Each of the three Adyen parts is fitted as "percent + fixed per payment" by
// least squares over every reported payment in the window, so a quote can
// price a customer whose average payment differs from ours. Pennies are
// rounded per payment in Adyen's report, so a fixed part and a percent are
// both needed to describe it honestly.
//
// PURE: node tests load it and the edge function imports it under Deno.

/** adyen_payments (rate_category, channel, card brand) -> the CRM's rate card key.
 * The 'amex' category also holds business and commercial Visa and Mastercard
 * cards (they are charged the Amex tier). In the UK in Dec 2026 every payment in
 * it was a business Visa or Mastercard. Those cost more than consumer credit and
 * have no CRM row of their own, so they are left out of the fit; only a card
 * whose brand is Amex prices the Amex rows. */
export function crmCostKey(rateCategory, channel, brand) {
  const cat = String(rateCategory || '');
  const online = channel !== 'pos';
  if (cat === 'card_present_debit') return 'cp_vm_debit';
  if (cat === 'card_present') return 'cp_vm_credit';
  if (cat === 'card_not_present_debit') return 'cnp_vm_debit';
  if (cat === 'card_not_present' || cat === 'keyed') return 'cnp_vm_credit';
  if (cat === 'amex') {
    if (!/^amex/i.test(String(brand || ''))) return null;
    return online ? 'cnp_amex' : 'cp_amex';
  }
  return null;
}

/** GBP -> UK, USD -> US. The CRM prices those two regions only. */
export function regionForCurrency(cur) {
  const c = String(cur || '').toUpperCase();
  return c === 'GBP' ? 'UK' : c === 'USD' ? 'US' : null;
}

/** The fewest reported payments a card type needs before its real cost is used. */
export const MIN_PAYMENTS = 300;

const PARTS = [['ic', 'interchange_minor'], ['scheme', 'scheme_fees_minor'], ['adyen', 'markup_minor']];

/** One payment's three cost parts in minor units, or null when it cannot be read
 *  (no report yet, or a refund moved its fees). commission_minor in the report is
 *  0 on this account; it is added to Adyen's part if it ever is not. */
export function costParts(feeBreakdown) {
  if (!feeBreakdown || typeof feeBreakdown !== 'object') return null;
  const entries = Object.values(feeBreakdown).filter((e) => e && typeof e === 'object');
  if (!entries.length) return null;
  if (entries.some((e) => Array.isArray(e.types) && e.types.includes('Refunded'))) return null;
  const out = { ic: 0, scheme: 0, adyen: 0 };
  for (const e of entries) {
    for (const [k, field] of PARTS) out[k] += Number(e[field]) || 0;
    out.adyen += Number(e.commission_minor) || 0;
  }
  return out;
}

/** Least squares y = pct% * x + fixed, kept to what a cost can be (never below
 *  zero): a negative fixed part refits as percent only, a negative percent as
 *  fixed only. s = { n, x, y, xx, xy } sums. Returns { pct, minor }. */
export function fitPctFixed(s) {
  if (!s || !s.n || !s.x) return { pct: 0, minor: 0 };
  const d = s.n * s.xx - s.x * s.x;
  let slope = d > 0 ? (s.n * s.xy - s.x * s.y) / d : s.y / s.x;
  let icpt = (s.y - slope * s.x) / s.n;
  // Percent only: the cost per pound across all of them, so the total matches
  // what Adyen charged. (A least squares line through zero leans on the big
  // payments and overstated Adyen's fee, 0.068% against 0.056% real.)
  if (icpt < 0) { icpt = 0; slope = s.y / s.x; }
  if (slope < 0) { slope = 0; icpt = s.y / s.n; }
  return { pct: Math.round(slope * 100 * 1000) / 1000, minor: Math.round(icpt * 100) / 100 };
}

const blank = () => ({ n: 0, x: 0, y: 0, xx: 0, xy: 0 });
const isBilling = (p) => /^(inv|card|quote)-/i.test(String(p?.merchant_reference || ''));

/**
 * Sum the window's payments into real costs per region and card type.
 * rows: adyen_payments { currency, rate_category, channel, amount_minor, fee_breakdown, success, merchant_reference }.
 * buy: buyRateFor(month, settings). Returns { UK: { currency, rows: { cp_vm_debit: {...} } }, US: ... }.
 * A card type below MIN_PAYMENTS is listed with real: false so the CRM keeps its typed cost.
 */
export function cardCosts(rows, buy = {}) {
  const acc = new Map();
  for (const p of rows || []) {
    if (!p || p.success === false || isBilling(p)) continue;
    const region = regionForCurrency(p.currency);
    const key = crmCostKey(p.rate_category, p.channel, p.card?.brand);
    const amt = Number(p.amount_minor) || 0;
    const parts = costParts(p.fee_breakdown);
    if (!region || !key || amt <= 0 || !parts) continue;
    const k = `${region}|${key}`;
    const a = acc.get(k) || { region, key, currency: String(p.currency).toUpperCase(), payments: 0, volume: 0, ic: blank(), scheme: blank(), adyen: blank() };
    a.payments += 1; a.volume += amt;
    for (const part of ['ic', 'scheme', 'adyen']) {
      const s = a[part], y = parts[part];
      s.n += 1; s.x += amt; s.y += y; s.xx += amt * amt; s.xy += amt * y;
    }
    acc.set(k, a);
  }
  const pct = Number(buy.percent ?? 0.10);
  const fixedFor = (cur) => Number(buy.fixedByCurrency?.[cur] ?? buy.fixedMinor ?? 0);
  const out = {};
  for (const a of acc.values()) {
    const ic = fitPctFixed(a.ic), scheme = fitPctFixed(a.scheme), adyen = fitPctFixed(a.adyen);
    const avg = a.volume / a.payments;
    const passThrough = a.ic.y + a.scheme.y + a.adyen.y;
    const r = out[a.region] || (out[a.region] = { currency: a.currency, franpos_rate_pct: pct, franpos_txn_minor: fixedFor(a.currency), rows: {} });
    r.rows[a.key] = {
      real: a.payments >= MIN_PAYMENTS,
      payments: a.payments,
      avg_ticket_minor: Math.round(avg),
      ic_rate_pct: ic.pct, ic_txn_minor: ic.minor,
      scheme_rate_pct: scheme.pct, scheme_txn_minor: scheme.minor,
      adyen_rate_pct: adyen.pct, adyen_txn_minor: adyen.minor,
      // What the reports actually charged, as a share of takings, before FranPOS.
      pass_through_pct: Math.round((passThrough / a.volume) * 100 * 1000) / 1000,
    };
  }
  return out;
}
