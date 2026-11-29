// supabase/functions/_shared/giftLedger.js
//
// D6 (5.12.143): THE GIFT CARD BALANCES REPORT for the accountant, from the gift card ledger
// (Platform gift_card_transactions: every issue, load, redeem, void and reverse, signed, with its
// site). Gift cards belong to the COMPANY: a card sold at one site can be spent at another, and each
// site's books (Xero, or a QuickBooks company per site) carry what that site sold and took. So the
// report gives, for a period:
//   owed at the start + sold + loaded - redeemed - voided (+ other) = owed at the end
//   the same per site (sold at the site, redeemed at the site), so cross site use is plain
//   cards expired with money left and cards not used for 12 months, for the accountant to decide on
//   breakage or unclaimed property (a state rule; ServOS decides nothing)
//   a check: the ledger's money owed now against the cards' own balances
// Pure: no network. gift-list (action 'balances') reads the rows; src/lib/giftLedger.test.js drives it.

const DAY = 86400000;
const n = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v)) : 0);
const KIND = { issue: 'sold', load: 'loaded', redeem: 'redeemed', void: 'voided' };
export const kindOf = (type) => KIND[String(type || '').toLowerCase()] || 'other';

/**
 * tx:    [{ card_id, type, amount_minor (signed), location_id, created_at }]
 * cards: [{ id, status, balance_minor, expires_at, issued_at }]
 * from, to: ISO instants (to exclusive). now: ms.
 * Money in minor units throughout.
 */
export function summariseGiftLedger({ tx = [], cards = [], from, to, now = Date.now() }) {
  const fromMs = Date.parse(from), toMs = Date.parse(to);
  if (!Number.isFinite(fromMs) || !Number.isFinite(toMs) || toMs <= fromMs) throw new Error('Choose a period.');
  let opening = 0;
  const period = { sold: 0, loaded: 0, redeemed: 0, voided: 0, other: 0 };
  const sites = new Map();
  const site = (id) => {
    const k = id || '(none)';
    if (!sites.has(k)) sites.set(k, { locationId: id || null, sold: 0, loaded: 0, redeemed: 0, voided: 0, other: 0 });
    return sites.get(k);
  };
  const lastUse = new Map();
  const ledgerNow = new Map();
  for (const t of tx || []) {
    const at = Date.parse(t?.created_at);
    if (!Number.isFinite(at)) continue;
    const amt = n(t.amount_minor);
    ledgerNow.set(t.card_id, (ledgerNow.get(t.card_id) || 0) + amt);
    if (at < toMs) lastUse.set(t.card_id, Math.max(lastUse.get(t.card_id) || 0, at));
    if (at < fromMs) { opening += amt; continue; }
    if (at >= toMs) continue;
    const k = kindOf(t.type);
    // Redeemed and voided are shown as positive figures that lower what is owed.
    const shown = k === 'redeemed' || k === 'voided' ? -amt : amt;
    period[k] += shown;
    site(t.location_id)[k] += shown;
  }
  const closing = opening + period.sold + period.loaded - period.redeemed - period.voided + period.other;
  // Owed at the end, per card (the ledger up to `to`), for the expired and the dormant lists.
  const owedAtEnd = new Map();
  for (const t of tx || []) {
    const at = Date.parse(t?.created_at);
    if (Number.isFinite(at) && at < toMs) owedAtEnd.set(t.card_id, (owedAtEnd.get(t.card_id) || 0) + n(t.amount_minor));
  }
  const expired = { count: 0, amount: 0 }, dormant = { count: 0, amount: 0 };
  for (const c of cards || []) {
    const owed = owedAtEnd.get(c.id) || 0;
    if (owed <= 0) continue;
    const exp = c.expires_at ? Date.parse(c.expires_at) : NaN;
    if (String(c.status) === 'expired' || (Number.isFinite(exp) && exp < toMs)) { expired.count += 1; expired.amount += owed; continue; }
    const last = lastUse.get(c.id) || Date.parse(c.issued_at) || 0;
    if (last && toMs - last > 365 * DAY) { dormant.count += 1; dormant.amount += owed; }
  }
  // The check, only for a period that ends now or later: the ledger against the cards' own balances.
  let check = null;
  if (toMs >= now - 60000) {
    const cardsOwed = (cards || []).filter((c) => String(c.status) !== 'blank').reduce((s, c) => s + n(c.balance_minor), 0);
    const ledgerOwed = [...ledgerNow.values()].reduce((s, v) => s + v, 0);
    check = { cards: cardsOwed, ledger: ledgerOwed, ok: cardsOwed === ledgerOwed };
  }
  return { opening, ...period, closing, sites: [...sites.values()], expired, dormant, check };
}

/** The report as a CSV for the accountant (money in major units). */
export function giftLedgerCsv(s, { siteName = (id) => id || 'No site', currency = '' } = {}) {
  const m = (v) => (n(v) / 100).toFixed(2);
  const rows = [
    ['Gift cards', currency],
    ['Owed at the start', m(s.opening)], ['Sold', m(s.sold)], ['Loaded', m(s.loaded)], ['Redeemed', m(s.redeemed)], ['Voided', m(s.voided)],
    ...(s.other ? [['Other', m(s.other)]] : []), ['Owed at the end', m(s.closing)], [],
    ['Site', 'Sold', 'Loaded', 'Redeemed', 'Voided'],
    ...s.sites.map((x) => [siteName(x.locationId), m(x.sold), m(x.loaded), m(x.redeemed), m(x.voided)]), [],
    ['Expired with money left', s.expired.count, m(s.expired.amount)],
    ['Not used for 12 months', s.dormant.count, m(s.dormant.amount)],
  ];
  return rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n') + '\n';
}
