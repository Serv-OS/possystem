// useSegmentDiscount.js: a segment's automatic discount, on the order screen while the order is rung in.
//
// 5.12.274 (Peter, 10 Dec 2026: "the discount needs to add during the order placing process not
// at the end ... like all other discounts"). 5.12.271 asked the server for the customer's segment
// discount only when the payment screen opened, so staff saw nothing on the order until Pay.
// This asks as soon as a customer is on the order, and again when the basket changes, and gives
// the order screen the same held promo the payment screen holds (lib/promoBasis.js heldPromo):
// one figure, worked out by the server (promo-redeem action `auto`), shown in both places.
//
// It only SHOWS the discount. The payment screen still applies and redeems it (CheckoutModal),
// so nothing about how the sale is charged, booked or refunded changes.
import { useEffect, useRef, useState } from 'react';
import { supabase, getActiveLocationSync, isMock } from './supabase';
import { fetchCustomerByPhone } from './customerLookup';
import { linesForPromo } from './combo.js';
import { promoBasketValue, heldPromo, promoCheckKey } from './promoBasis';
import { promoBasketLines } from '../../supabase/functions/_shared/promoMath.js';

const idByPhone = new Map();   // phone -> customer id (or null), for this page's life

async function customerIdOf(customer) {
  const known = customer?.customerId || customer?.id;
  if (known) return known;
  const phone = customer?.phone;
  if (!phone) return null;
  if (idByPhone.has(phone)) return idByPhone.get(phone);
  const found = await fetchCustomerByPhone(phone).catch(() => null);
  const id = found?.customerId || null;
  if (found) idByPhone.set(phone, id);   // a failed lookup is asked again, a "no such customer" is not
  return id;
}

/**
 * @param {object} p
 * @param {object|null} p.customer      the order's customer ({ phone, customerId? })
 * @param {Array}       p.items         the order's lines
 * @param {number}      p.discountedSub goods after item, check and automatic discounts
 * @param {number}      p.subtotal      goods after item discounts (fallback basis)
 * @param {number}      p.deliveryFee
 * @param {boolean}     [p.off]         do not ask (training mode, the order brought its own promo)
 * @returns {object|null} the held promo ({ code, code_id, amount, label, auto:true, customerId, fresh }) or null
 */
export function useSegmentDiscount({ customer, items, discountedSub, subtotal, deliveryFee = 0, off = false }) {
  const [held, setHeld] = useState(null);
  const asked = useRef('');
  const who = customer?.customerId || customer?.id || customer?.phone || '';
  const basis = promoBasketValue({ discountedSub: Number.isFinite(Number(discountedSub)) ? Number(discountedSub) : null, subtotal });
  const lines = promoBasketLines(linesForPromo(Array.isArray(items) ? items : []));
  const fee = Number(deliveryFee) || 0;
  const key = !who || off || !lines.length ? '' : `${who}|${promoCheckKey(basis, lines)}|${Math.round(fee * 100)}`;

  useEffect(() => {
    asked.current = key;
    if (!key || isMock || !supabase) { setHeld(null); return undefined; }
    // A short wait, so ringing in several items quickly asks once.
    const t = setTimeout(async () => {
      try {
        const cid = await customerIdOf(customer);
        if (asked.current !== key) return;
        if (!cid) { setHeld(null); return; }
        const { data, error } = await supabase.functions.invoke('promo-redeem', { body: {
          action: 'auto', location_id: getActiveLocationSync(), customer_id: cid, channel: 'pos',
          basket: { subtotal: basis, lines, delivery_fee: fee },
        } });
        if (asked.current !== key) return;
        if (!error && data?.found && data.code) {
          setHeld({ ...heldPromo(data.code, data, basis, lines, fee), label: data.offer?.name || data.discount?.label || data.code, auto: true, customerId: cid, askedKey: key });
        } else {
          setHeld(null);
        }
      } catch { if (asked.current === key) setHeld(null); }
    }, 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // While a new answer is on its way the last one stays on screen (no flicker as items are rung
  // in), marked `fresh: false` so the payment screen is never started from an old figure.
  if (!key || !held || !(Number(held.amount) > 0)) return null;
  const { askedKey, ...promo } = held;
  return { ...promo, fresh: askedKey === key };
}
