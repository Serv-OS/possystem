// 5.12.310: UK and US words. UK venues read exactly what they read before; a US venue reads the US word;
// the words the US texting campaign quotes never move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WORD_PAIRS, UK_WORDS, venueWord, venueText, venueWordsIn, usWords } from '../../supabase/functions/_shared/venueWords.js';
import { withStopWords } from '../../supabase/functions/_shared/regionPack.js';
import { getDefaultTemplate, MESSAGE_TYPES } from '../../supabase/functions/_shared/message-types.ts';
import { smsConsentWords } from './smsConsent.js';
import { COUNTER_TYPE, orderTypeChip } from './counterOrder.js';
import { orderTypeChoices, orderTypePillWords } from './online/orderTiming.js';
import { buildCollectionSlots } from './online/collectionSlots.js';
import { collectionLabel } from './collectionLabel.js';
import { hoursRows, siteVenue } from '../surfaces/website/hours.js';
import { t, englishKeys, languageKeys, usEnglishKeys } from './i18n.js';

const US = { currency: 'USD' };
const NOT_US = [{ currency: 'GBP' }, { currency: 'EUR' }, 'GBP', 'EUR', null, undefined, '', {}, { currency: 'AUD' }];

test('every word on the list is unchanged outside the US, and where no venue is known', () => {
  assert.ok(UK_WORDS.length > 100);
  for (const venue of NOT_US) {
    assert.equal(usWords(venue), false);
    for (const w of UK_WORDS) for (const typed of [w, w.toUpperCase(), w[0].toUpperCase() + w.slice(1)]) {
      assert.equal(venueWord(typed, venue), typed);
      assert.equal(venueText(`Your [[${typed}]] here`, venue), `Your ${typed} here`);
      assert.equal(venueWordsIn(`Your ${typed} here`, [w], venue), `Your ${typed} here`);
    }
  }
});

test('the agreed US words, with the capitals that were typed', () => {
  const say = { Rota: 'Schedule', rotas: 'schedules', Holiday: 'Time off', Takeaway: 'To go', 'Take away': 'To go', 'Eat in': 'Dine in',
    Collection: 'Pickup', collection: 'pickup', COLLECTION: 'PICKUP', Bill: 'Check', bills: 'checks', Starters: 'Appetizers', Mains: 'Entrees',
    Puddings: 'Desserts', Postcode: 'ZIP code', Tronc: 'Tip pool', 'New starter': 'New hire', 'Sort code': 'Routing number', 'Bank holiday': 'Public holiday',
    'Annual leave': 'Paid time off (PTO)', County: 'State', Wastage: 'Waste', Surname: 'Last name', Fortnightly: 'Every two weeks', pence: 'cents', pounds: 'dollars',
    Colour: 'Color', Cancelled: 'Canceled', Labour: 'Labor', Organisation: 'Organization', Centre: 'Center', Grey: 'Gray', Licence: 'License',
    Programme: 'Program', Catalogue: 'Catalog', Enquiry: 'Inquiry', authorised: 'authorized', Customise: 'Customize', recognised: 'recognized',
    organisations: 'organizations', emphasise: 'emphasize', personalisation: 'personalization' };
  for (const [uk, us] of Object.entries(say)) assert.equal(venueWord(uk, US), us);
  for (const p of WORD_PAIRS) assert.ok(p.length === 2 || p.length === 4, p[0]);
  // the same in both countries (Peter's list)
  for (const w of ['Timesheet', 'Service charge', 'Mobile number']) assert.equal(venueWord(w, US), w);
  // only a marked word moves
  assert.equal(venueText('Our Collection: order for [[collection]]', US), 'Our Collection: order for pickup');
  assert.equal(venueWordsIn('{{cancelled}} is cancelled', ['cancelled'], US), '{{cancelled}} is canceled', 'a tag is never changed');
});

// The campaign (CMddc2e6..., resubmitted 16 Dec 2026) quotes these. Change the campaign first, then this.
test('the words the US texting campaign quotes are exactly as submitted', () => {
  assert.equal(smsConsentWords('Mozz - Sandy', 'order'), 'By giving your number you agree to get texts from Mozz - Sandy about this order, sent by ServOS. Message frequency varies. Msg & data rates may apply. Reply STOP to opt out, HELP for help.');
  const sms = (type) => withStopWords(getDefaultTemplate(type, 'sms', 'US').body, 'USD');
  assert.equal(sms('order_confirmation'), 'Thanks {{customer_name}}! Order #{{order_number}} confirmed at {{venue_name}}. Ready around {{collection_time}}. Total: {{order_total}}. Reply STOP to opt out.');
  assert.equal(sms('order_ready'), 'Hi {{customer_name}}, your order #{{order_number}} is ready for pickup at {{venue_name}}! Reply STOP to opt out.');
  assert.equal(sms('order_status'), 'Hi {{customer_name}}, update on your order #{{order_number}} at {{venue_name}}: your order is now being prepared. Reply STOP to opt out.');
  // the sender of those texts does not use the word list at all
  assert.doesNotMatch(readFileSync(new URL('../../supabase/functions/order-notify/index.ts', import.meta.url), 'utf8'), /venueWords/);
});

test('default messages: UK and Irish words as they were, US spelling in a US venue, tags untouched', () => {
  for (const mt of MESSAGE_TYPES) for (const ch of mt.channels) {
    for (const c of [null, undefined, 'UK', 'IE', 'GB']) assert.deepEqual(getDefaultTemplate(mt.type, ch, c), mt.defaults[ch] || null);
    const us = getDefaultTemplate(mt.type, ch, 'US');
    const tags = (s) => (String(s || '').match(/\{\{\w+\}\}/g) || []).join();
    if (us) { assert.equal(tags(us.body), tags(mt.defaults[ch].body)); assert.equal(tags(us.subject), tags(mt.defaults[ch].subject)); }
  }
  assert.match(getDefaultTemplate('loyalty_welcome', 'email', 'US').body, /loyalty program! You can now/);
  assert.equal(getDefaultTemplate('booking_cancelled', 'email', 'US').subject, 'Booking canceled: {{venue_name}}, {{date}}');
  assert.match(getDefaultTemplate('booking_cancelled', 'sms', 'US').body, /is canceled\./);
});

test('online ordering: the order type, the slots and the tracker time follow the venue', () => {
  assert.equal(orderTypeChip('collection', { venue: US }).label, 'Pickup');
  assert.equal(orderTypeChip('takeaway', { venue: US }).label, 'To go');
  assert.equal(orderTypeChip('collection', { venue: { currency: 'GBP' } }).label, 'Collection');
  assert.equal(orderTypeChip('collection').label, 'Collection');
  assert.equal(orderTypeChip(COUNTER_TYPE, { counterLabel: 'Collection at the hatch', venue: US }).label, 'Collection at the hatch', "a venue's own words");
  assert.deepEqual(orderTypeChoices([{ id: 'collection' }], US)[0], { id: 'collection', label: 'Pickup', desc: 'Pick up at the venue' });
  assert.deepEqual(orderTypeChoices([{ id: 'collection' }], { currency: 'GBP' })[0], { id: 'collection', label: 'Collection', desc: 'Collect at the venue' });
  assert.equal(orderTypePillWords('collection', { types: [1], location: US }), 'Pickup only');

  const day = [{ open: '11:00', close: '13:00' }];
  const hours = { weekly: { mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day } };
  const now = new Date('2026-12-16T12:00:00Z');
  const slots = (currency, tz) => buildCollectionSlots({ opening_hours: hours, currency }, tz, 30, 3, now);
  const us = slots('USD', 'America/Denver'); const uk = slots('GBP', 'America/Denver'); const none = slots(undefined, 'America/Denver');
  assert.deepEqual(us.map((s) => s.iso), uk.map((s) => s.iso), 'the same slots, only the words differ');
  assert.deepEqual([us[0].day, us[0].label], ['Today', '11:00 AM']);
  assert.ok(us.some((s) => s.label === '12:45 PM') && us.some((s) => s.day === 'Fri, Dec 18'));
  assert.deepEqual([uk[0].label, uk.some((s) => s.label === '12:45'), uk.some((s) => s.day === 'Fri 18 Dec' || s.day === 'Fri, 18 Dec')], ['11:00', true, true]);
  assert.deepEqual(none, uk);

  const at = '2026-12-16T23:30:00Z';
  assert.equal(collectionLabel(at, 'America/Denver', now, 'USD'), '4:30 PM');
  assert.equal(collectionLabel('16:30', 'America/Denver', now, 'USD'), '4:30 PM');
  assert.equal(collectionLabel(at, 'America/Denver', now), '16:30', 'the kitchen and the POS are unchanged');
  assert.equal(collectionLabel('16:30', 'Europe/London', now, 'GBP'), '16:30');
});

test("the venue's website: US hours and words only where every venue is in the US", () => {
  const h = { weekly: { mon: [{ open: '11:00', close: '21:00' }] } };
  const mon = (venue) => hoursRows(h, 'America/Denver', { todayFirst: false, venue })[0].text;
  assert.equal(mon(US), '11:00 AM to 9:00 PM');
  assert.equal(mon({ currency: 'GBP' }), '11:00 to 21:00');
  assert.equal(mon(undefined), '11:00 to 21:00');
  assert.equal(siteVenue([US, US]), US);
  assert.equal(siteVenue([US, { currency: 'GBP' }]), null);
  assert.equal(siteVenue([]), null);
});

test('the kiosk: US English at a US venue, the same English elsewhere, other languages unchanged', () => {
  const was = globalThis.localStorage;
  const at = (cur) => { globalThis.localStorage = { getItem: (k) => (k === 'rpos-active-currency' ? cur : null), setItem() {}, removeItem() {} }; };
  try {
    at('GBP');
    const uk = Object.fromEntries(englishKeys().map((k) => [k, t(k, 'en')]));
    assert.equal(uk['k2.start.takeaway'], 'Take away');
    at('EUR'); for (const k of englishKeys()) assert.equal(t(k, 'en'), uk[k]);
    at('USD');
    assert.equal(t('k2.start.eatIn', 'en'), 'Dine in');
    assert.equal(t('k2.start.takeaway', 'en'), 'To go');
    assert.equal(t('orderType.takeaway', 'en'), 'To go');
    for (const k of usEnglishKeys()) {
      assert.ok(uk[k] != null, `${k} is a key the kiosk has`);
      assert.deepEqual(t(k, 'en').match(/\{\w+\}/g), uk[k].match(/\{\w+\}/g), `${k} keeps its values`);
    }
    for (const k of englishKeys().filter((x) => !usEnglishKeys().includes(x))) assert.equal(t(k, 'en'), uk[k]);
    // no UK only word is left in the English a US guest reads
    const left = englishKeys().filter((k) => new RegExp(`(?<![A-Za-z{])(${UK_WORDS.filter((w) => !['main', 'pound', 'pounds', 'collect'].includes(w)).join('|')}|eating in|VAT)(?![A-Za-z}])`, 'i').test(t(k, 'en')));
    assert.deepEqual(left.map((k) => `${k}: ${t(k, 'en')}`), []);
    for (const k of languageKeys('es', 'k2.start')) assert.equal(t(k, 'es'), (at('GBP'), t(k, 'es')));
  } finally { if (was === undefined) delete globalThis.localStorage; else globalThis.localStorage = was; }
});
