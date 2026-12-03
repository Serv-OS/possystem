// v5.12.213: Multi site menu prices show the sites' currency, not the browser's last venue
// (no localStorage in node, so the "active venue" here is the GBP default).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { money, setMsmCurrency, msmCurrencyOf } from '../../backoffice/sections/msm/msmStyle.js';

test('US company shows $ even when the active venue is UK', () => {
  setMsmCurrency(msmCurrencyOf([{ currency: 'USD' }, { currency: 'usd' }]));
  assert.equal(money(30), '$30.00');
});
test('UK company stays £', () => {
  setMsmCurrency(msmCurrencyOf([{ currency: 'GBP' }]));
  assert.equal(money(3.5), '£3.50');
});
test('mixed or unknown currencies fall back to the active venue', () => {
  assert.equal(msmCurrencyOf([{ currency: 'USD' }, { currency: 'GBP' }]), null);
  assert.equal(msmCurrencyOf([{}]), null);
  setMsmCurrency(null);
  assert.equal(money(1), '£1.00');
});
test('blank stays blank', () => { assert.equal(money(null), ''); });
