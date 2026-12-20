// src/lib/foodHall/hallOrder.js
//
// FOOD HALL release 1 (19 Dec 2026): one venue's share of a hall basket, priced EXACTLY as
// online ordering prices a counter collect card order (src/surfaces/online/OnlineCheckout.jsx,
// the subtotal, offers and tax block and onPaymentSuccess), with the same library functions.
// No gift card, promo code, loyalty reward, tip or delivery in a hall order (release 1).
// PURE: no clock, no network (the caller passes now, the venue's offers and its tax setup).
// The server prices every venue again (place_food_hall_order → place_public_order).

import { evaluateAutoDiscounts, toAppliedDiscount } from '../discountEngine.js';
import { buildScheduleCtx } from '../scheduleCtx.js';
import { computeOrderTaxUnified, chargesAddedOnRate, taxCtxHasConfig } from '../taxCompute.js';
import { publicCheckTaxFields, offerTaxForOnline } from '../publicCheckTax.js';
import { creditDiscounts } from '../taxBasis.js';
import { onlineChargedTotalMinor, buildDeclaredDiscounts } from '../publicOrder.js';
import { tender, finishTenders } from '../accounting/tenders.js';
import { linesWithoutPicks, comboFieldsOf } from '../online/comboCart.js';

export const HALL_ORDER_TYPE = 'dine-in';   // counter collect: eaten in the hall (lib/counterOrder.js)

const unitOf = (l) => l.price + (l.mods || []).reduce((m, x) => m + (Number(x.price) || 0), 0);

/** A hall order ref: FH- and 5 letters or digits. Each venue's order is <ref>-1, <ref>-2, ... */
export function newHallRef(rand = Math.random) {
  let s = '';
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  for (let i = 0; i < 5; i += 1) s += abc[Math.floor(rand() * abc.length) % abc.length];
  return `FH-${s}`;
}

/** The money for one venue's lines: what OnlineCheckout works out for the same basket. */
export function hallVenueMoney({ cart, taxCtx = null, taxRates = [], autoRules = [], tz = null, orderType = HALL_ORDER_TYPE, scheduleCtx = null }) {
  const lines = Array.isArray(cart) ? cart : [];
  const subtotal = lines.reduce((s, l) => s + unitOf(l) * (l.qty || 1), 0);
  const discountItems = linesWithoutPicks(lines).map((l, i) => ({
    uid: l.uid || l.key || l.id || `l${i}`, cat: l.cat || null, cats: l.cats || null,
    price: unitOf(l), qty: l.qty || 1, name: l.name || 'Item',
  }));
  const autoDiscounts = evaluateAutoDiscounts(discountItems, autoRules || [], 'online', scheduleCtx || buildScheduleCtx(tz)).map(toAppliedDiscount);
  const autoDiscountMinor = Math.round(autoDiscounts.reduce((s, d) => s + (d.value || 0), 0) * 100);
  const taxLines = lines.map((l, i) => ({
    uid: l.uid || l.key || l.id || `l${i}`, price: unitOf(l), qty: l.qty || 1,
    itemId: l.itemId ?? null, cat: l.cat ?? null, cats: Array.isArray(l.cats) ? l.cats : null,
    taxProfileId: l.taxProfileId ?? null, taxRateId: l.taxRateId || l.tax_rate_id || null,
    taxOverrides: l.taxOverrides || l.tax_overrides || {},
  }));
  const ctx = taxCtx || { taxRates };
  const taxBreakdown = computeOrderTaxUnified(taxLines, ctx, orderType);
  const subtotalMinor = Math.round(subtotal * 100);
  const discountedSubtotalMinor = Math.max(0, subtotalMinor - autoDiscountMinor);
  const discountedTaxBreakdown = (!taxBreakdown || autoDiscountMinor <= 0 || subtotalMinor <= 0) ? taxBreakdown
    : offerTaxForOnline(taxBreakdown, {
      lines: taxLines, discounts: autoDiscounts, goods: subtotalMinor / 100, charged: discountedSubtotalMinor / 100,
      retax: (ls) => computeOrderTaxUnified(ls, ctx, orderType),
    });
  let basis = null;
  try {
    basis = computeOrderTaxUnified(taxLines, ctx, orderType, {
      discounts: [...autoDiscounts, ...creditDiscounts({ promo: 0, loyalty: 0 })], deliveryFee: 0,
    });
  } catch { basis = null; }
  const charged = (basis && (basis.checkBasisApplied || chargesAddedOnRate(basis))) ? basis : discountedTaxBreakdown;
  const exclusiveTaxMinor = Math.round((charged?.exclusiveTax || 0) * 100);
  const remainingMinor = Math.max(0, discountedSubtotalMinor + exclusiveTaxMinor);
  return {
    subtotal, autoDiscounts, chargedTaxBreakdown: charged, hasTaxConfig: taxCtxHasConfig(ctx),
    remainingMinor, totalMinor: onlineChargedTotalMinor({ remainingMinor, giftAppliedMinor: 0 }),
  };
}

/**
 * Part 3: a gift card over the hall basket, shared in proportion (rounded down), the pennies left
 * one each to the first counters with room; never more than a counter's own total.
 * KEEP IN SYNC with place_food_hall_order (20261222a): the server sets the same numbers.
 * @param {number} giftMinor  @param {number[]} totals  venue totals in basket order
 * @returns {number[]} the gift part of each venue
 */
export function hallGiftShares(giftMinor, totals) {
  const t = (totals || []).map((x) => Math.max(0, Math.round(Number(x) || 0)));
  const sum = t.reduce((a, b) => a + b, 0);
  const gift = Math.min(Math.max(0, Math.round(Number(giftMinor) || 0)), sum);
  const out = t.map((x) => (sum > 0 ? Math.floor((gift * x) / sum) : 0));
  let left = gift - out.reduce((a, b) => a + b, 0);
  while (left > 0) {
    for (let i = 0; i < t.length && left > 0; i += 1) if (out[i] < t[i]) { out[i] += 1; left -= 1; }
  }
  return out;
}

/**
 * One venue's order and paid check, in the shapes OnlineCheckout sends place_public_order.
 * `ref` is the venue's own ref (<hall ref>-<n>); the server sets it again from the hall ref.
 */
/** A table number as typed or from the table's QR code: trimmed, at most 12 characters, '' when none. */
export function hallTableNumber(v) {
  const t = String(v ?? '').replace(/\s+/g, ' ').trim().replace(/^table\s*/i, '');
  return t.slice(0, 12);
}

export function buildHallVenueOrder({ venue, money, cart, ref, checkId, customer, menuId = null, payId = null, processor = 'adyen', now, tz = null, prepMin = 0, orderType = HALL_ORDER_TYPE, hallRef, hallName = '', gift = null, table = null }) {
  const at = now instanceof Date ? now : new Date(now);
  // Ready time: now plus the venue's own prep time, as online ordering quotes it (ASAP).
  const ready = new Date(at.getTime() + Math.max(0, Number(prepMin) || 0) * 60_000);
  const items = (cart || []).map((l, i) => ({
    uid: l.uid || l.key || l.id || `l${i}`,
    itemId: l.itemId, name: l.name, price: l.price,
    qty: l.qty || 1, mods: l.mods || [], notes: l.notes || '',
    menuId: l.menuId || null, cat: l.cat || null, cats: l.cats || null, parentId: l.parentId || null,
    kitchenName: l.kitchenName || null, receiptName: l.receiptName || null,
    status: 'sent', fired: true, course: l.noKitchen ? 0 : 1,
    ...comboFieldsOf(l),
  }));
  // 5.12.330: brought to the table (the hall's "To my table") or collected at the counter.
  const tableNo = hallTableNumber(table);
  const cust = {
    ...customer, paid: true, counter_collect: !tableNo,
    ...(tableNo ? { tableLabel: tableNo, food_hall_table: true } : {}),
    food_hall_ref: hallRef, ...(hallName ? { food_hall_name: hallName } : {}),
  };
  const amount = money.remainingMinor / 100;
  // Part 3: this venue's part of a gift card used over the hall basket (gift.minor), and the card.
  const giftMinor = Math.min(money.remainingMinor, Math.max(0, Math.round(Number(gift?.minor) || 0)));
  const cardMinor = money.remainingMinor - giftMinor;
  const giftRecord = giftMinor > 0 ? {
    card_id: gift.card_id || null, code_last4: gift.code_last4 || null, applied: giftMinor,
    idempotency_key: gift.idempotency_key || null, food_hall_ref: hallRef,
  } : null;
  const order = {
    ref, location_id: venue, type: orderType, status: 'prep', source: 'online', items,
    customer: { ...cust, collection_at: ready.toISOString() },
    total: money.totalMinor / 100,
    paid: true, payment_method: cardMinor > 0 ? 'card' : 'gift_card',
    sent_at: at.toISOString(),
    collection_time: ready.toLocaleTimeString('en-GB', { ...(tz ? { timeZone: tz } : {}), hour: '2-digit', minute: '2-digit', hour12: false }),
    is_asap: true,
    menu_id: menuId || null,
    discounts: buildDeclaredDiscounts({ autoDiscounts: money.autoDiscounts, promo: null, reward: null }),
  };
  const check = {
    id: checkId, ref, location_id: venue, server: 'Online', staff_id: null, covers: 1,
    order_type: orderType, customer: cust,
    items: items.map((i) => ({ ...i, voided: false })),
    discounts: money.autoDiscounts, subtotal: money.subtotal, service: 0, tip: 0,
    ...publicCheckTaxFields(money.chargedTaxBreakdown, { hasTaxConfig: money.hasTaxConfig, goods: money.subtotal }),
    total: amount, method: cardMinor > 0 ? 'card' : 'gift_card',
    tenders: finishTenders([
      ...(giftRecord ? [tender('gift_card', giftMinor / 100, 0, { giftCardId: giftRecord.card_id })] : []),
      ...(cardMinor > 0 ? [tender('card', cardMinor / 100, 0, { pspRef: payId, processor })] : []),
    ]),
    stripe_payment_intent_id: cardMinor > 0 ? payId : null,
    payment_intents: payId && cardMinor > 0 ? [{ id: payId, amountMinor: cardMinor }] : null,
    processor, drawer_id: null, shift_id: null, closed_at: at.toISOString(), status: 'paid', refunds: [],
    table_id: null, table_label: tableNo ? `Table ${tableNo}` : `Online ${ref}`, source: 'online', gift_card: giftRecord, loyalty: null,
  };
  return { order, check };
}
