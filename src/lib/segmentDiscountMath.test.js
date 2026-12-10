import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { segmentDiscountFor } from './segmentDiscountMath.js';

const offer = (over = {}) => ({ code: 'AUTOAAAA', code_id: 'c1', offer: { id: 'o1', name: 'Staff', reward_type: 'percent', reward_value: 100, include_category_ids: [], exclude_category_ids: [], min_spend: null, ...over } });
const lines = [{ itemId: 'a', price: 4, qty: 1, cat: 'drinks' }, { itemId: 'b', price: 6, qty: 1, cat: 'food' }];

test('100% off takes the whole basket', () => {
  const r = segmentDiscountFor([offer()], { subtotal: 10, lines });
  assert.equal(r.amount, 10);
  assert.equal(r.code, 'AUTOAAAA');
});

test('a category rule only takes the goods in those categories', () => {
  const r = segmentDiscountFor([offer({ include_category_ids: ['drinks'] })], { subtotal: 10, lines });
  assert.equal(r.amount, 4);
});

test('nothing in the chosen categories: no discount', () => {
  assert.equal(segmentDiscountFor([offer({ include_category_ids: ['merch'] })], { subtotal: 10, lines }), null);
});

test('below the minimum spend: no discount', () => {
  assert.equal(segmentDiscountFor([offer({ reward_value: 10, min_spend: 20 })], { subtotal: 10, lines }), null);
});

test('the offer worth most wins', () => {
  const r = segmentDiscountFor([
    { ...offer({ id: 'o1', reward_value: 10 }), code: 'AUTOTEN' },
    { ...offer({ id: 'o2', reward_value: 50 }), code: 'AUTOFIFTY' },
  ], { subtotal: 10, lines });
  assert.equal(r.code, 'AUTOFIFTY');
  assert.equal(r.amount, 5);
});

test('no offers, bad rows: null', () => {
  assert.equal(segmentDiscountFor([], { subtotal: 10, lines }), null);
  assert.equal(segmentDiscountFor(null, { subtotal: 10, lines }), null);
  assert.equal(segmentDiscountFor([{ code: '', offer: {} }, null], { subtotal: 10, lines }), null);
});

test('the server lists the customer offers with the fields the maths reads, and reads while it checks the caller', () => {
  const src = fs.readFileSync(new URL('../../supabase/functions/promo-redeem/index.ts', import.meta.url), 'utf8');
  for (const f of ['reward_type', 'reward_value', 'reward_item_id', 'reward_label', 'min_spend', 'include_category_ids', 'exclude_category_ids']) {
    assert.ok(src.includes(`${f}: offer.${f}`), `auto answer carries ${f}`);
  }
  assert.ok(src.includes('none: true'));
  // The gate still comes before any answer or write.
  const auto = src.slice(src.indexOf("if (action === 'auto')"), src.indexOf("if (action === 'redeem')"));
  assert.ok(auto.indexOf('if (!gate.allow) return gate.response!;') < auto.indexOf('ensureAutoCode('));
  assert.ok(auto.indexOf('if (!gate.allow) return gate.response!;') < auto.indexOf('await offersP'));
});

test('the order screen asks once per customer, never per item', () => {
  const src = fs.readFileSync(new URL('./useSegmentDiscount.js', import.meta.url), 'utf8');
  const effect = src.slice(src.indexOf('useEffect(() => {'), src.indexOf('}, [who]);'));
  assert.ok(effect.includes('offersFor(customer)'));
  assert.ok(src.includes('}, [who]);'));
});

test('5.12.281: reads start before the checks, writes only after them', () => {
  const src = fs.readFileSync(new URL('../../supabase/functions/promo-redeem/index.ts', import.meta.url), 'utf8');
  const auto = src.slice(src.indexOf("if (action === 'auto')"), src.indexOf("if (action === 'redeem')"));
  const gate = auto.indexOf('checkLoyaltyAuthority(');
  assert.ok(auto.indexOf('venueFacts(locationId)') < auto.indexOf('authenticateCaller(req)'));
  assert.ok(gate > 0 && auto.indexOf('if (!gate.allow) return gate.response') < auto.indexOf('ensureAutoCode('));
  assert.ok(auto.indexOf('if (!gate.allow) return gate.response') < auto.indexOf('read = await offersP'));
  // the part that runs before the checks never writes
  const before = auto.slice(0, auto.indexOf('authenticateCaller(req)'));
  assert.ok(!/ensureAutoCode\(|\.insert\(|\.update\(|\.rpc\(/.test(before));
  assert.ok(/VENUE_TTL_MS = 10 \* 60 \* 1000/.test(src) && /OFFERS_TTL_MS = 60 \* 1000/.test(src));
});
