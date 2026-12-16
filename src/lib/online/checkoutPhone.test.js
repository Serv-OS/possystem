// 5.12.309: the Phone box is optional on a US pickup, and reads a number typed the US way.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkoutPhone, PHONE_CHECK_WORDS, PHONE_CHECK_OR_EMPTY_WORDS } from './checkoutPhone.js';
import { smsConsentWords } from '../smsConsent.js';

const US = { currency: 'USD' }; const UK = { currency: 'GBP' };

test('US pickup: an empty box is fine and sends no number', () => {
  for (const phone of ['', '   ', null, undefined]) {
    assert.deepEqual(checkoutPhone({ phone, venue: US }), { required: false, ok: true, send: '', problem: null });
  }
});

test('US: a number typed the way the box shows it is accepted and sent clean', () => {
  for (const phone of ['(801) 555-1234', '801-555-1234', '801.555.1234', '8015551234', '1 801 555 1234', '+1 (801) 555-1234']) {
    const r = checkoutPhone({ phone, venue: US });
    assert.equal(r.ok, true, phone); assert.equal(r.send, '+18015551234', phone); assert.equal(r.problem, null);
  }
  assert.equal(checkoutPhone({ phone: '+44 7700 900123', venue: US }).send, '+447700900123', 'a visitor keeps their own country code');
});

test('US: something typed that is not a number is refused in words, and never sent', () => {
  for (const phone of ['555', '5551234', 'abc', '0000000000']) {
    assert.deepEqual(checkoutPhone({ phone, venue: US }), { required: false, ok: false, send: '', problem: PHONE_CHECK_OR_EMPTY_WORDS }, phone);
    assert.equal(checkoutPhone({ phone, venue: US, isDelivery: true }).problem, PHONE_CHECK_WORDS, phone);
  }
});

test('US delivery still needs a number, for the driver', () => {
  assert.deepEqual(checkoutPhone({ phone: '', venue: US, isDelivery: true }), { required: true, ok: false, send: '', problem: null });
  assert.equal(checkoutPhone({ phone: '(801) 555-1234', venue: US, isDelivery: true }).ok, true);
});

test('every other venue keeps the rule it had, letter for letter', () => {
  const old = /^\+?[0-9 ]{7,}$/;
  for (const venue of [UK, { currency: 'EUR' }, {}, null, undefined]) {
    for (const isDelivery of [false, true]) {
      for (const phone of ['', '07700 900123', '+447700900123', '(801) 555-1234', '123456', '1234567', ' 07700900123', 'abc']) {
        const r = checkoutPhone({ phone, venue, isDelivery });
        assert.equal(r.ok, old.test(phone), phone); assert.equal(r.send, phone.replace(/\s+/g, '')); assert.equal(r.required, true); assert.equal(r.problem, null);
      }
    }
  }
});

test('the checkout uses this one rule for the button, the words, the star and the order', () => {
  const src = readFileSync(new URL('../../surfaces/online/OnlineCheckout.jsx', import.meta.url), 'utf8');
  assert.match(src, /checkoutPhone\(\{ phone, venue: location, isDelivery \}\)/);
  assert.match(src, /if \(!phoneRule\.ok\) return false;/);
  assert.match(src, /if \(!phoneRule\.ok && !phoneRule\.problem\) missing\.push\('phone number'\);/);
  assert.match(src, /phone: phoneRule\.send,/);
  assert.match(src, /label=\{phoneRule\.required \? 'Phone' : 'Phone \(optional\)'\}/);
  assert.match(src, /required=\{phoneRule\.required\}/);
  assert.ok(!src.includes('[0-9 ]{7,}'), 'no second copy of the old rule');
});

test('the consent words the Twilio campaign quotes have not changed', () => {
  assert.equal(smsConsentWords('Mozz', 'order'), 'By giving your number you agree to get texts from Mozz about this order, sent by ServOS. Message frequency varies. Msg & data rates may apply. Reply STOP to opt out, HELP for help.');
});
