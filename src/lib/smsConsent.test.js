// 5.12.262: the US text consent line and the opt out words. The Twilio campaign quotes these words,
// so a change here that is not made there gets the campaign's texts blocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isUsSmsVenue, smsConsentWords, SMS_STOP_WORDS } from './smsConsent.js';
import { withStopWords, SMS_STOP_WORDS as SERVER_STOP } from '../../supabase/functions/_shared/regionPack.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('only a US venue is a US text venue', () => {
  assert.equal(isUsSmsVenue('USD'), true);
  assert.equal(isUsSmsVenue('usd'), true);
  assert.equal(isUsSmsVenue({ currency: 'USD' }), true);
  for (const v of ['GBP', 'EUR', '', null, undefined, {}, { currency: 'GBP' }]) assert.equal(isUsSmsVenue(v), false);
});

test('the consent words name the venue and carry every part the carriers ask for', () => {
  const w = smsConsentWords('Mozz Sandy', 'order');
  assert.equal(w, 'By giving your number you agree to get texts from Mozz Sandy about this order, sent by ServOS. Message frequency varies. Msg & data rates may apply. Reply STOP to opt out, HELP for help.');
  assert.match(smsConsentWords('Mozz Sandy', 'booking'), /about this booking, sent by ServOS/);
  assert.match(smsConsentWords('Mozz Sandy', 'waitlist'), /about your table, sent by ServOS/);
  assert.match(smsConsentWords('', 'order'), /texts from this venue about/);
});

test('a US text ends with the opt out words, once, and no other venue changes', () => {
  assert.equal(SMS_STOP_WORDS, SERVER_STOP);
  assert.equal(withStopWords('Your order is ready!', 'USD'), 'Your order is ready! Reply STOP to opt out.');
  assert.equal(withStopWords('Your order is ready!  ', { currency: 'USD' }), 'Your order is ready! Reply STOP to opt out.');
  assert.equal(withStopWords('Ready. Reply STOP to opt out.', 'USD'), 'Ready. Reply STOP to opt out.');
  assert.equal(withStopWords('Ready. Text stop to end.', 'USD'), 'Ready. Text stop to end.');
  for (const v of ['GBP', 'EUR', null, undefined, '']) assert.equal(withStopWords('Your order is ready!', v), 'Your order is ready!');
  assert.equal(withStopWords('', 'USD'), '');
});

test('send-sms adds the opt out words and leaves room for them', () => {
  const src = read('supabase/functions/send-sms/index.ts');
  assert.match(src, /withStopWords\(body\.message\.slice\(0, 1570\), venueCurrency\)/);
});

test('every guest phone box has the consent line', () => {
  for (const f of ['src/surfaces/online/OnlineCheckout.jsx', 'src/surfaces/qr/QrCheckout.jsx', 'src/surfaces/KioskApp.jsx',
    'src/surfaces/waitlist/WaitlistJoinSurface.jsx', 'src/surfaces/online/BookingWidget.jsx', 'src/surfaces/online/BookingRequestBits.jsx']) {
    const src = read(f);
    assert.match(src, /import SmsConsentNote from/, `${f} imports the line`);
    assert.match(src, /<SmsConsentNote venue=/, `${f} draws the line`);
  }
  // It draws nothing outside the US.
  assert.match(read('src/components/SmsConsentNote.jsx'), /if \(!isUsSmsVenue\(venue\)\) return null;/);
});
