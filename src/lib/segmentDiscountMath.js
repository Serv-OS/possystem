// segmentDiscountMath.js: which of a customer's automatic offers is worth most on a basket.
//
// 5.12.275: the order screen works a segment discount out itself as items are rung in, from the
// offers promo-redeem (action `auto`) listed for the customer. This is the SAME choice the server
// makes in that action (supabase/functions/promo-redeem/index.ts): skip an offer below its minimum
// spend, skip a free item that is not in the basket, skip one worth nothing, take the biggest.
//
// PURE: runs under node --test.
import { promoDiscountForBasket } from '../../supabase/functions/_shared/promoMath.js';

/**
 * @param {Array} offers  [{ code, code_id, offer: { id, name, reward_type, reward_value, ... } }]
 * @param {object} basket { subtotal, lines, deliveryFee }
 * @returns {{ code, code_id, offer, discount, amount }|null}
 */
export function segmentDiscountFor(offers, basket = {}) {
  const subtotal = Number(basket.subtotal) || 0;
  let best = null;
  for (const o of Array.isArray(offers) ? offers : []) {
    if (!o || !o.code || !o.offer || typeof o.offer !== 'object') continue;
    if (o.offer.min_spend != null && subtotal < Number(o.offer.min_spend)) continue;
    const discount = promoDiscountForBasket(o.offer, { subtotal, lines: Array.isArray(basket.lines) ? basket.lines : null, deliveryFee: Number(basket.deliveryFee) || 0 });
    if (discount?.missing) continue;
    const amount = Number(discount?.amount) || 0;
    if (amount <= 0) continue;   // nothing to show on the bill (bonus points are credited with the sale)
    if (!best || amount > best.amount) best = { code: o.code, code_id: o.code_id, offer: o.offer, discount, amount };
  }
  return best;
}
