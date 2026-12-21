// src/lib/discountLines.js: what each discount on a closed check really took off.
//
// 21 Dec 2026 (Peter, check R74801: "why is it showing £50 discount which isnt possible"). A
// latte had Staff Drinks 100% on its line, then On Shift 50% went on the whole check. The till
// saved On Shift as { type: 'percent', value: 50, amount: 0 }: nothing was left to take off.
// Six Back Office screens read a discount as `d.amount || d.value`, so an amount of 0 fell
// through to the RATE and 50% showed as 50.00 in money. And an item discount (it lives on the
// line, item.discount) was never listed at all, so the discount that really made the latte free
// was invisible.
//
// THE RULE, one place:
//   * a check discount is its saved `amount` whenever it has one, 0 included;
//   * only an old row with no amount falls back: a fixed discount's value is money, a percent's
//     value is a rate and is never shown as money (the shared money rule,
//     _shared/tradingSales.js recordedDiscountMinor, reads `amount` only, the same way);
//   * an item discount is what came off its own line: price x qty less the line after its
//     discount (taxBasis.lineAfterItemDiscount, the till's own maths). Voided lines and gift
//     cards sold take no discount.
// Amounts are NOT rounded (a check discount is stored unrounded, 10% of 4.75 is 0.475, and the
// database's day totals add them exactly): the screens round what they show.
// PURE: runs under node --test.

import { lineAfterItemDiscount } from './taxBasis.js';

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const words = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The money one check discount took off (major units, never negative). */
export function discountMoney(d) {
  if (!d || typeof d !== 'object') return 0;
  // A saved amount counts, 0 included; null or '' is no amount (Number would read them as 0).
  const amt = d.amount == null || d.amount === '' ? null : num(d.amount);
  if (amt != null) return Math.max(0, amt);
  if (d.type === 'percent') return 0;
  return Math.max(0, num(d.value) ?? 0);
}

const liveItem = (i) => !!i && typeof i === 'object' && !i.voided && i.status !== 'voided'
  && i.kind !== 'gift_card_sale' && i.noDiscount !== true;

/** The money one line's own item discount took off (major units). */
export function itemDiscountMoney(i) {
  if (!liveItem(i) || !i.discount) return 0;
  const base = (num(i.price) ?? 0) * (i.qty || 1);   // the same quantity rule as lineAfterItemDiscount
  // Not rounded per line: the till works unrounded (50% of 18.99 is 9.495), as the database's
  // day totals do (20270208a). Totals round once; the screen rounds what it shows.
  return Math.max(0, base - lineAfterItemDiscount(i));
}

/**
 * Every discount on a check as a list: check discounts first (as saved), then item discounts.
 * Each entry: { label, amount, scope: 'check' | 'item', item (the line's name, items only),
 * rate (the percent, when it is one), raw (the saved discount) }.
 */
export function discountLines(check) {
  const out = [];
  const list = Array.isArray(check?.discounts) ? check.discounts : [];
  for (const d of list) {
    if (!d || typeof d !== 'object') continue;
    out.push({
      label: words(d.label) || words(d.name) || words(d.reason) || 'Discount',
      amount: discountMoney(d), scope: 'check', item: null,
      rate: d.type === 'percent' ? num(d.value) : null, raw: d,
    });
  }
  const items = Array.isArray(check?.items) ? check.items : [];
  for (const i of items) {
    if (!liveItem(i) || !i.discount) continue;
    // A Combo's item discount is stamped on the Combo and on each pick (lib/combo.js): one
    // discount, so a pick that took nothing off is not listed or counted again.
    if (i.comboRole === 'pick' && itemDiscountMoney(i) === 0) continue;
    const d = i.discount;
    out.push({
      label: words(d.label) || words(d.name) || words(d.reason) || 'Item discount',
      amount: itemDiscountMoney(i), scope: 'item', item: words(i.name),
      rate: d.type === 'percent' ? num(d.value) : null, raw: d,
    });
  }
  return out;
}

/** The check discounts' money only (what reports that already read item prices after item discounts need). */
export const checkDiscountsTotal = (check) => (Array.isArray(check?.discounts) ? check.discounts : [])
  .reduce((s, d) => s + discountMoney(d), 0);

/** Every discount's money on a check, check and item discounts together. */
export const allDiscountsTotal = (check) => discountLines(check).reduce((s, l) => s + l.amount, 0);
