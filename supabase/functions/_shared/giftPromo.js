// supabase/functions/_shared/giftPromo.js (5.12.229)
//
// Promo codes on ONLINE gift card sales. Peter, 7 Dec 2026: buy a $50 card and pay $40 with a
// code, $100 for $75, $250 for $175, $500 for $300, and those cards carry their own terms.
//
// THE RULES
//   * A promo lives on gift_brand_config.promos (Platform, staff only; the public config call
//     never returns it). Each promo: { code, active, tiers: [{ value_minor, off_minor }],
//     terms, expiry_months, starts_on, ends_on, archived }.
//   * A code works on the exact card values in its tiers only. $50 with the code pays $40; a $60
//     card with the code is refused with the values it does work on.
//   * The CUSTOMER pays charge = value - off. The CARD is worth the full value.
//   * The price is never taken from the purchase row at fulfilment (that row has been writable
//     with the public key, see giftPurchaseProof.ts). gift-fulfill and adyen-webhook work the
//     price out again from the promo on the config, so a forged row cannot buy a $500 card for
//     $40. A promo turned off or past its end date after the customer paid still prices the paid
//     purchase (expectedCharge ignores active and dates); only checkout (quote) checks them.
//   * Promos are archived, never deleted, so a paid purchase can always be priced.
//
// PURE, no imports: node tests load it, and the edge functions share it.

export const PROMO_MAX = 50;
export const PROMO_TERMS_MAX = 4000;

/** A code as typed: trimmed, upper case, letters, digits, dash and underscore only. */
export function normPromoCode(v) {
  return String(v ?? '').trim().toUpperCase().replace(/\s+/g, '');
}

const CODE_OK = /^[A-Z0-9_-]{3,32}$/;
const DAY_OK = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Check and tidy the promo list Back Office saves. Returns { ok, promos } or { ok: false, error }.
 * Archived promos are kept (a paid purchase may still need its price).
 */
export function cleanPromos(list) {
  if (!Array.isArray(list)) return { ok: false, error: 'Promos must be a list.' };
  if (list.length > PROMO_MAX) return { ok: false, error: `At most ${PROMO_MAX} promo codes.` };
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    const code = normPromoCode(raw?.code);
    if (!CODE_OK.test(code)) return { ok: false, error: `"${raw?.code ?? ''}" is not a valid code. Use 3 to 32 letters or numbers.` };
    if (seen.has(code)) return { ok: false, error: `${code} is in the list twice.` };
    seen.add(code);
    const tiers = [];
    const values = new Set();
    for (const t of Array.isArray(raw?.tiers) ? raw.tiers : []) {
      const value = Math.round(Number(t?.value_minor));
      const off = Math.round(Number(t?.off_minor));
      if (!Number.isFinite(value) || value <= 0) return { ok: false, error: `${code}: every card value must be above 0.` };
      if (!Number.isFinite(off) || off <= 0 || off >= value) return { ok: false, error: `${code}: the amount off must be above 0 and below the card value.` };
      if (values.has(value)) return { ok: false, error: `${code}: the same card value is listed twice.` };
      values.add(value);
      tiers.push({ value_minor: value, off_minor: off });
    }
    if (!tiers.length) return { ok: false, error: `${code}: add at least one card value.` };
    tiers.sort((a, b) => a.value_minor - b.value_minor);
    const exp = raw?.expiry_months == null || raw?.expiry_months === '' ? null : Math.round(Number(raw.expiry_months));
    if (exp != null && (!Number.isFinite(exp) || exp < 1 || exp > 120)) return { ok: false, error: `${code}: expiry must be 1 to 120 months, or blank.` };
    const startsOn = raw?.starts_on ? String(raw.starts_on) : null;
    const endsOn = raw?.ends_on ? String(raw.ends_on) : null;
    if (startsOn && !DAY_OK.test(startsOn)) return { ok: false, error: `${code}: start date must be a date.` };
    if (endsOn && !DAY_OK.test(endsOn)) return { ok: false, error: `${code}: end date must be a date.` };
    if (startsOn && endsOn && endsOn < startsOn) return { ok: false, error: `${code}: the end date is before the start date.` };
    const terms = String(raw?.terms ?? '').trim();
    if (terms.length > PROMO_TERMS_MAX) return { ok: false, error: `${code}: terms are too long.` };
    out.push({
      code,
      active: raw?.active !== false && raw?.archived !== true,
      archived: raw?.archived === true,
      tiers,
      terms: terms || null,
      expiry_months: exp,
      starts_on: startsOn,
      ends_on: endsOn,
    });
  }
  return { ok: true, promos: out };
}

/** The promo with this code (archived or not), or null. */
export function findPromo(promos, code) {
  const c = normPromoCode(code);
  if (!c || !Array.isArray(promos)) return null;
  return promos.find((p) => normPromoCode(p?.code) === c) || null;
}

/** The tier for this card value, or null. */
export function tierFor(promo, valueMinor) {
  const v = Math.round(Number(valueMinor));
  return (promo?.tiers || []).find((t) => Math.round(Number(t.value_minor)) === v) || null;
}

/**
 * Can a customer use this code right now? `today` is YYYY-MM-DD on the venue's clock.
 * Returns { ok: true, promo } or { ok: false, reason, message }.
 */
export function promoUsable(promos, code, today) {
  const p = findPromo(promos, code);
  if (!p || p.archived) return { ok: false, reason: 'unknown', message: 'That promo code is not valid.' };
  if (p.active === false) return { ok: false, reason: 'off', message: 'That promo code has ended.' };
  if (p.starts_on && today && today < p.starts_on) return { ok: false, reason: 'not_started', message: 'That promo code has not started yet.' };
  if (p.ends_on && today && today > p.ends_on) return { ok: false, reason: 'ended', message: 'That promo code has ended.' };
  return { ok: true, promo: p };
}

/**
 * The price at checkout. Returns { ok, value_minor, off_minor, charge_minor, promo } or a refusal
 * that names the card values the code works on.
 */
export function quotePromo(promos, code, valueMinor, today) {
  const u = promoUsable(promos, code, today);
  if (!u.ok) return u;
  const t = tierFor(u.promo, valueMinor);
  if (!t) return { ok: false, reason: 'wrong_value', message: 'That code works on other card values.', tiers: u.promo.tiers };
  const value = Math.round(Number(valueMinor));
  return { ok: true, value_minor: value, off_minor: t.off_minor, charge_minor: value - t.off_minor, promo: u.promo };
}

/**
 * What a purchase must have been paid, worked out from the promo config, never trusted from
 * the row. No promo: the card value. A promo code the config no longer has, or a value it has
 * no tier for: null (refuse; a person checks it in Back Office).
 * Ignores active and dates on purpose: the customer may have paid just before a promo ended.
 */
export function expectedCharge(purchase, promos) {
  const value = Math.round(Number(purchase?.amount_minor));
  if (!Number.isFinite(value) || value <= 0) return null;
  const code = normPromoCode(purchase?.promo_code);
  if (!code) return value;
  const p = findPromo(promos, code);
  const t = p ? tierFor(p, value) : null;
  if (!t) return null;
  return value - Math.round(Number(t.off_minor));
}

/** The terms printed on the card: the promo's own terms, then the venue's gift card terms. */
export function cardTerms(generalTerms, promo) {
  const parts = [promo?.terms, generalTerms].map((s) => String(s ?? '').trim()).filter(Boolean);
  return parts.length ? parts.join('\n\n') : null;
}

/** The public view of a promo for the purchase page: no list of other codes, just this one. */
export function publicPromo(promo) {
  if (!promo) return null;
  return {
    code: promo.code,
    tiers: promo.tiers.map((t) => ({ value_minor: t.value_minor, off_minor: t.off_minor, charge_minor: t.value_minor - t.off_minor })),
    terms: promo.terms || null,
    expiry_months: promo.expiry_months ?? null,
    ends_on: promo.ends_on || null,
  };
}

/**
 * 5.12.230: gift cards sold ONLINE in a period, for the accountant. Online sales are not posted
 * to QuickBooks or Xero (they are entered by hand), so this gives the three figures to enter:
 * money taken, promo discount, and gift card value owed. Counts purchases fulfilled in
 * [from, to). charge_minor missing (no promo, or before 5.12.229) means paid = card value.
 * @param {Array<{ amount_minor, charge_minor?, promo_code?, location_id?, status?, fulfilled_at? }>} purchases
 */
export function summariseOnlineGiftSales(purchases, from, to) {
  const fromMs = Date.parse(from), toMs = Date.parse(to);
  const out = { count: 0, card_value: 0, paid: 0, promo_discount: 0, by_code: [], by_site: [] };
  const codes = new Map(), sites = new Map();
  const add = (m, k, row) => {
    const v = m.get(k) || { key: k, count: 0, card_value: 0, paid: 0, promo_discount: 0 };
    v.count += 1; v.card_value += row.value; v.paid += row.paid; v.promo_discount += row.value - row.paid;
    m.set(k, v);
  };
  for (const p of purchases || []) {
    if (String(p?.status || '') !== 'fulfilled') continue;
    const at = Date.parse(p?.fulfilled_at || '');
    if (!Number.isFinite(at) || at < fromMs || at >= toMs) continue;
    const value = Math.round(Number(p.amount_minor)) || 0;
    const charge = p.charge_minor == null ? value : Math.round(Number(p.charge_minor));
    const paid = Math.min(value, Math.max(0, Number.isFinite(charge) ? charge : value));
    const row = { value, paid };
    out.count += 1; out.card_value += value; out.paid += paid; out.promo_discount += value - paid;
    add(codes, normPromoCode(p.promo_code) || '', row);
    add(sites, p.location_id || '', row);
  }
  out.by_code = [...codes.values()].map(({ key, ...v }) => ({ code: key || null, ...v })).sort((a, b) => b.card_value - a.card_value);
  out.by_site = [...sites.values()].map(({ key, ...v }) => ({ locationId: key || null, ...v })).sort((a, b) => b.card_value - a.card_value);
  return out;
}

/** CSV lines for the online sales section of the accountant's download (major units). */
export function onlineGiftCsv(o, { siteName = (id) => id || '', currency = '' } = {}) {
  const m = (v) => (Math.round(Number(v) || 0) / 100).toFixed(2);
  const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
  const lines = [
    '',
    q('Gift cards sold online (from 7 Dec 2026 these are in the daily QuickBooks entry or Xero invoice)'),
    [q('Line'), q(`Amount ${currency}`.trim())].join(','),
    [q('Money taken (card payments)'), m(o.paid)].join(','),
    [q('Promo discount (marketing cost)'), m(o.promo_discount)].join(','),
    [q('Gift card value owed (gift card liability)'), m(o.card_value)].join(','),
    '',
    [q('Promo code'), q('Cards'), q('Card value'), q('Paid'), q('Promo discount')].join(','),
    ...o.by_code.map((r) => [q(r.code || 'No code'), r.count, m(r.card_value), m(r.paid), m(r.promo_discount)].join(',')),
    '',
    [q('Site'), q('Cards'), q('Card value'), q('Paid'), q('Promo discount')].join(','),
    ...o.by_site.map((r) => [q(siteName(r.locationId)), r.count, m(r.card_value), m(r.paid), m(r.promo_discount)].join(',')),
  ];
  return lines.join('\n');
}

/**
 * 5.12.231: gift cards sold ONLINE go into the daily QuickBooks entry and the daily Xero invoice
 * of the site and business day they were issued on (fulfilled_at), from this business day on.
 * Days before it were entered by hand (the Balances report), so they are never sent again.
 */
export const ONLINE_GIFT_POST_FROM = '2026-12-07';

/** The online gift card sales of one business day, for the accounting planners, or null. */
export function onlineGiftDay(purchases, fromMs, toMs) {
  const s = summariseOnlineGiftSales(purchases, new Date(fromMs).toISOString(), new Date(toMs).toISOString());
  if (!s.count || !s.card_value) return null;
  return { count: s.count, value: s.card_value, paid: s.paid, discount: s.promo_discount, byCode: s.by_code };
}
