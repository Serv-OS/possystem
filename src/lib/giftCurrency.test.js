// 5.12.211 (Peter, 3 Dec 2026: "we need to fix the giftcards too"): a US company's gift page read
// £25.00 because formatAmount() defaulted to pounds. It now follows the gift card's currency.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const { formatAmount, giftSymbol } = await import('../surfaces/gift/giftHelpers.js');

test('a US venue page reads dollars with no currency passed', () => {
  store.set('rpos-active-currency', 'USD');
  assert.equal(formatAmount(2500), '$25.00');
  assert.equal(giftSymbol(), '$');
});

test('a UK venue page is unchanged', () => {
  store.set('rpos-active-currency', 'GBP');
  assert.equal(formatAmount(2500), '£25.00');
});

test('a currency the server sends wins', () => {
  store.set('rpos-active-currency', 'GBP');
  assert.equal(formatAmount(1050, 'usd'), '$10.50');
  assert.equal(formatAmount(1050, 'eur'), '€10.50');
  assert.equal(formatAmount(1050, 'gbp'), '£10.50');
});
