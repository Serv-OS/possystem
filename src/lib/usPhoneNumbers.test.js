// 5.12.212 (Peter, 3 Dec 2026: "US accounts use a US phone number", "make sure texts come from a US
// number too", "only for US accounts").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toE164, formatPhone, smsFromFor } from '../../supabase/functions/_shared/regionPack.js';
import { displayNumberAccepted, isUsNumber, keypadText } from './ukMobile.js';
import { templateCsv } from './customerImport.js';

const UK = '+447576584620';
const US = '+16283773923';

test('texts: a US venue sends from the US number, every other venue from the UK one', () => {
  assert.equal(smsFromFor({ venue: 'USD', to: '+18015551234', ukFrom: UK, usFrom: US }), US);
  assert.equal(smsFromFor({ venue: 'GBP', to: '+447700900123', ukFrom: UK, usFrom: US }), UK);
  assert.equal(smsFromFor({ venue: 'EUR', to: '+353851234567', ukFrom: UK, usFrom: US }), UK);
  // a UK venue texting a +1 number still sends from the UK number (US number is for US accounts only)
  assert.equal(smsFromFor({ venue: 'GBP', to: '+18015551234', ukFrom: UK, usFrom: US }), UK);
  assert.equal(smsFromFor({ venue: { currency: 'USD' }, to: '', ukFrom: UK, usFrom: US }), US);
});

test('texts: no US number set means the UK number, as before', () => {
  assert.equal(smsFromFor({ venue: 'USD', to: '+18015551234', ukFrom: UK, usFrom: '' }), UK);
});

test('texts: venue not known goes by the number texted', () => {
  assert.equal(smsFromFor({ venue: null, to: '+18015551234', ukFrom: UK, usFrom: US }), US);
  assert.equal(smsFromFor({ venue: null, to: '+447700900123', ukFrom: UK, usFrom: US }), UK);
});

test('a US number is read with the exchange checked', () => {
  assert.equal(toE164('(801) 555-1234', 'USD'), '+18015551234');
  assert.equal(toE164('1-801-555-1234', 'USD'), '+18015551234');
  assert.equal(toE164('801 155 1234', 'USD'), null);   // exchange never starts 1
  assert.equal(toE164('07700 900123', 'GBP'), '+447700900123');
});

test('numbers are shown the venue\'s way', () => {
  assert.equal(formatPhone('+18015551234', 'USD'), '(801) 555-1234');
  assert.equal(formatPhone('8015551234', 'USD'), '(801) 555-1234');
  assert.equal(formatPhone('+447700900123', 'USD'), '+44 7700 900123');
  assert.equal(formatPhone('+447700900123', 'GBP'), '07700 900123');
  assert.equal(formatPhone('+18015551234', 'GBP'), '+1 (801) 555-1234');
  assert.equal(formatPhone('not a number', 'USD'), 'not a number');
  assert.equal(formatPhone('', 'USD'), '');
});

test('the customer display takes only a US number at a US venue', () => {
  assert.equal(displayNumberAccepted('8015551234', 'USD'), true);
  assert.equal(displayNumberAccepted('18015551234', 'USD'), true);
  assert.equal(displayNumberAccepted('5551234', 'USD'), false);      // 7 digits passed before
  assert.equal(displayNumberAccepted('07700900123', 'USD'), false);
  assert.equal(displayNumberAccepted('07700900123', 'GBP'), true);   // UK unchanged
  assert.equal(isUsNumber('+18015551234'), true);
  assert.equal(isUsNumber('+8015551234'), false);
});

test('the display keypad writes a US number as it is typed', () => {
  assert.equal(keypadText('801', 'USD'), '801');
  assert.equal(keypadText('8015', 'USD'), '(801) 5');
  assert.equal(keypadText('8015551234', 'USD'), '(801) 555-1234');
  assert.equal(keypadText('07700900123', 'GBP'), '07700900123');
});

test('the customer import template shows a US number for a US company', () => {
  assert.ok(templateCsv({ country: 'US' }).includes('(801) 555-0123'));
  assert.ok(templateCsv({ country: 'GB' }).includes('07700 900123'));
  assert.ok(templateCsv().includes('07700 900123'));
});
