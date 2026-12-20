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
 * One venue's order and paid check, in the shapes OnlineCheckout sends place_public_order.
 * `ref` is the venue's own ref (<hall ref>-<n>); the server sets it again from the hall ref.
 */
export function buildHallVenueOrder({ venue, money, cart, ref, checkId, customer, menuId = null, payId = null, processor = 'adyen', now, tz = null, prepMin = 0, orderType = HALL_ORDER_TYPE, hallRef, hallName = '' }) {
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
  const cust = {
    ...customer, paid: true, counter_collect: true,
    food_hall_ref: hallRef, ...(hallName ? { food_hall_name: hallName } : {}),
  };
  const amount = money.remainingMinor / 100;
  const order = {
    ref, location_id: venue, type: orderType, status: 'prep', source: 'online', items,
    customer: { ...cust, collection_at: ready.toISOString() },
    total: money.totalMinor / 100,
    paid: true, payment_method: 'card',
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
    total: amount, method: 'card',
    tenders: finishTenders([tender('card', amount, 0, { pspRef: payId, processor })]),
    stripe_payment_intent_id: payId,
    payment_intents: payId ? [{ id: payId, amountMinor: money.remainingMinor }] : null,
    processor, drawer_id: null, shift_id: null, closed_at: at.toISOString(), status: 'paid', refunds: [],
    table_id: null, table_label: `Online ${ref}`, source: 'online', gift_card: null, loyalty: null,
  };
  return { order, check };
}
