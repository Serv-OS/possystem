// useSegmentDiscount.js: a segment's automatic discount, on the order screen while the order is rung in.
//
// 5.12.274 (Peter, 10 Dec 2026: "the discount needs to add during the order placing process not
// at the end ... like all other discounts"). 5.12.271 asked the server for the customer's segment
// discount only when the payment screen opened, so staff saw nothing on the order until Pay.
//
// 5.12.276 (Peter, same day: "it worked but super slowly ... at scale with lots of these the
// system would not be quick enough"). 5.12.274 asked the server again for every item rung in, and
// each ask took about 3 seconds. Now:
//   1. The server is asked ONCE per customer (promo-redeem action `auto`). Its answer lists every
//      offer the customer holds, with the fields a discount is worked out from.
//   2. The amount is then worked out HERE, with the same maths the server uses
//      (supabase/functions/_shared/promoMath.js), so it changes the instant an item is added.
//   3. A venue with no automatic offer says so (`none`), and nothing is asked there for 2 minutes.
//   4. A customer's answer is kept for 2 minutes, so taking them off and on does not ask again.
//
// It only SHOWS the discount. The payment screen still asks the server, applies and redeems it
// (CheckoutModal), so nothing about how the sale is charged, booked or refunded changes.
import { useEffect, useState } from 'react';
import { supabase, getActiveLocationSync, isMock } from './supabase';
import { fetchCustomerByPhone, normalisePhone } from './customerLookup';
import { linesForPromo } from './combo.js';
import { promoBasketValue, heldPromo } from './promoBasis';
import { segmentDiscountFor } from './segmentDiscountMath.js';
import { promoBasketLines } from '../../supabase/functions/_shared/promoMath.js';

const NONE_MS = 2 * 60 * 1000;      // a venue with no automatic offer is not asked again for this long
const ANSWER_MS = 2 * 60 * 1000;    // a customer's offers are kept this long

const idByPhone = new Map();        // phone -> customer id, for this page's life
const noneUntil = new Map();        // location id -> time until which the venue has no automatic offer
const answers = new Map();          // `${location}|${customer id}` -> { at, cid, offers } (or a promise of it)

async function customerIdOf(customer, loc) {
  const known = customer?.customerId || customer?.id;
  if (known) return known;
  const phone = customer?.phone;
  if (!phone) return null;
  if (idByPhone.has(phone)) return idByPhone.get(phone);
  let id = null;
  let answered = false;
  // One small read (the same one the customer lookup starts with), not the whole loyalty lookup.
  try {
    const phoneN = normalisePhone(phone);
    if (phoneN && loc) {
      const { data, error } = await supabase.rpc('customer_by_phone', { p_location_id: String(loc), p_phone: phoneN });
      if (!error) { id = data?.id || null; answered = true; }
    }
  } catch { /* fall through to the full lookup */ }
  if (!answered) {
    const found = await fetchCustomerByPhone(phone).catch(() => undefined);
    if (found !== undefined) { id = found?.customerId || null; answered = true; }
  }
  if (answered && id) idByPhone.set(phone, id);
  return id;
}

async function offersFor(customer) {
  const loc = getActiveLocationSync();
  if (!loc || (noneUntil.get(loc) || 0) > Date.now()) return { cid: null, offers: [] };
  const cid = await customerIdOf(customer, loc);
  if (!cid) return { cid: null, offers: [] };
  const k = `${loc}|${cid}`;
  const have = answers.get(k);
  if (have && (have.then || Date.now() - have.at < ANSWER_MS)) return have;
  const ask = (async () => {
    const { data, error } = await supabase.functions.invoke('promo-redeem', { body: {
      action: 'auto', location_id: loc, customer_id: cid, channel: 'pos', basket: { subtotal: 0, lines: [], delivery_fee: 0 },
    } });
    if (error) throw error;
    if (data?.none) noneUntil.set(loc, Date.now() + NONE_MS);
    const done = { at: Date.now(), cid, offers: Array.isArray(data?.offers) ? data.offers : [] };
    answers.set(k, done);
    return done;
  })();
  answers.set(k, ask);
  ask.catch(() => { if (answers.get(k) === ask) answers.delete(k); });   // a failed ask is asked again next time
  return ask;
}

/**
 * @param {object} p
 * @param {object|null} p.customer      the order's customer ({ phone, customerId? })
 * @param {Array}       p.items         the order's lines
 * @param {number}      p.discountedSub goods after item, check and automatic discounts
 * @param {number}      p.subtotal      goods after item discounts (fallback basis)
 * @param {number}      p.deliveryFee
 * @param {boolean}     [p.off]         do not ask (training mode, the order brought its own promo)
 * @returns {object|null} the held promo ({ code, code_id, amount, label, auto:true, customerId, fresh:true }) or null
 */
export function useSegmentDiscount({ customer, items, discountedSub, subtotal, deliveryFee = 0, off = false }) {
  const who = off ? '' : String(customer?.customerId || customer?.id || customer?.phone || '');
  const [got, setGot] = useState(null);   // { who, cid, offers }

  useEffect(() => {
    if (!who || isMock || !supabase) { setGot(null); return undefined; }
    let alive = true;
    offersFor(customer)
      .then((a) => { if (alive) setGot({ who, cid: a.cid, offers: a.offers }); })
      .catch(() => { if (alive) setGot(null); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [who]);

  if (!who || !got || got.who !== who || !got.cid || !got.offers.length) return null;
  const lines = promoBasketLines(linesForPromo(Array.isArray(items) ? items : []));
  if (!lines.length) return null;
  const basis = promoBasketValue({ discountedSub: Number.isFinite(Number(discountedSub)) ? Number(discountedSub) : null, subtotal });
  const fee = Number(deliveryFee) || 0;
  const best = segmentDiscountFor(got.offers, { subtotal: basis, lines, deliveryFee: fee });
  if (!best) return null;
  return {
    ...heldPromo(best.code, { code_id: best.code_id, offer: { id: best.offer.id }, discount: best.discount }, basis, lines, fee),
    label: best.offer.name || best.discount.label || best.code, auto: true, customerId: got.cid, fresh: true,
  };
}
