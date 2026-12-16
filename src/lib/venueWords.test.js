// 5.12.310: UK and US words. UK venues read exactly what they read before; a US venue reads the US word;
// the words the US texting campaign quotes never move.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WORD_PAIRS, UK_WORDS, venueWord, venueText, venueWordsIn, usWords } from '../../supabase/functions/_shared/venueWords.js';
import { aOrAn, receiptOrderType } from '../../supabase/functions/_shared/venueWords.js';
import { dayLong, dayShort, opensWords, clockShort, guestSay } from '../../supabase/functions/_shared/venueDates.js';
import { collectionLabel as serverLabel } from '../../supabase/functions/_shared/collection-label.ts';
import { counterReadyText } from '../../supabase/functions/_shared/counterCollect.js';
import { bookingTimeRefusal, guestTimeWords, guestClosedDayWords } from '../../supabase/functions/_shared/bookingOptimiser.js';
import { withStopWords } from '../../supabase/functions/_shared/regionPack.js';
import { getDefaultTemplate, MESSAGE_TYPES } from '../../supabase/functions/_shared/message-types.ts';
import { smsConsentWords } from './smsConsent.js';
import { COUNTER_TYPE, orderTypeChip } from './counterOrder.js';
import { orderTypeChoices, orderTypePillWords } from './online/orderTiming.js';
import { buildCollectionSlots } from './online/collectionSlots.js';
import { collectionLabel } from './collectionLabel.js';
import { hoursRows, siteVenue } from '../surfaces/website/hours.js';
import { formatHoursPreview } from './openingHours.js';
import { taxTermFor } from './receiptTax.js';
import { buildCustomerReceiptDoc } from './printDoc.js';
import { boardWords, normaliseDisplay, newDisplayTemplate, DEFAULT_LABELS } from './orderScreen/orderScreenStatus.js';
import { promoRefusalWords } from './online/promoEntry.js';
import { cartResetWords } from './online/siblingVenues.js';
import { deliveryBlockWords } from './online/deliveryCoverage.js';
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
    Basket: 'Cart', baskets: 'carts', Colour: 'Color', Cancelled: 'Canceled', Labour: 'Labor', Organisation: 'Organization', Centre: 'Center', Grey: 'Gray', Licence: 'License',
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
// The one thing that moved in 5.12.310 is the time filled in: the campaign's sample says [11:30 AM], and the
// text said 11:30. The template, and every other character, is pinned here.
test('the words the US texting campaign quotes are exactly as submitted', () => {
  assert.equal(smsConsentWords('Mozz - Sandy', 'order'), 'By giving your number you agree to get texts from Mozz - Sandy about this order, sent by ServOS. Message frequency varies. Msg & data rates may apply. Reply STOP to opt out, HELP for help.');
  const sms = (type) => withStopWords(getDefaultTemplate(type, 'sms', 'US').body, 'USD');
  assert.equal(sms('order_confirmation'), 'Thanks {{customer_name}}! Order #{{order_number}} confirmed at {{venue_name}}. Ready around {{collection_time}}. Total: {{order_total}}. Reply STOP to opt out.');
  assert.equal(sms('order_ready'), 'Hi {{customer_name}}, your order #{{order_number}} is ready for pickup at {{venue_name}}! Reply STOP to opt out.');
  assert.equal(sms('order_status'), 'Hi {{customer_name}}, update on your order #{{order_number}} at {{venue_name}}: your order is now being prepared. Reply STOP to opt out.');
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
  assert.ok(us.some((s) => s.label === '12:45 PM') && us.some((s) => s.day === 'Fri Dec 18'));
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

test('the order confirmed text: only the filled in time reads the US way, as the campaign sample', () => {
  const now = new Date('2026-12-16T18:00:00Z');
  const den = 'America/Denver';
  const text = (country, when) => getDefaultTemplate('order_confirmation', 'sms', country).body.replace('{{customer_name}}', 'Sam').replace('{{order_number}}', 'R1234').replace('{{venue_name}}', 'Mozz - Sandy').replace('{{order_total}}', '$32.54').replace('{{collection_time}}', when);
  assert.equal(text('US', serverLabel('2026-12-16T18:30:00Z', den, now, 'USD')), 'Thanks Sam! Order #R1234 confirmed at Mozz - Sandy. Ready around 11:30 AM. Total: $32.54.');
  assert.equal(text('UK', serverLabel('2026-12-16T18:30:00Z', den, now, 'GBP')), 'Thanks Sam! Order #R1234 confirmed at Mozz - Sandy. Ready around 11:30. Total: $32.54.');
  // the same answers on the server and on the page, and today's answers everywhere outside the US
  const old = (src, tz) => {
    const s = String(src); if (/^\d{1,2}:\d{2}$/.test(s)) return s;
    const d = new Date(s); const ymd = (x) => x.toLocaleDateString('en-CA', { timeZone: tz });
    const hm = d.toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false });
    if (ymd(d) === ymd(now)) return hm;
    if (ymd(d) === ymd(new Date(now.getTime() + 86400000))) return `Tomorrow ${hm}`;
    return `${d.toLocaleDateString('en-GB', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' })}, ${hm}`;
  };
  for (const tz of ['Europe/London', den]) for (const src of ['16:30', '2026-12-16T21:05:00Z', '2026-12-17T16:30:00Z', '2026-12-19T16:30:00Z', '2027-09-04T09:00:00Z']) {
    for (const v of ['GBP', 'EUR', null, undefined]) { assert.equal(serverLabel(src, tz, now, v), old(src, tz)); assert.equal(collectionLabel(src, tz, now, v), old(src, tz)); }
    assert.equal(serverLabel(src, tz, now, 'USD'), collectionLabel(src, tz, now, 'USD'));
  }
  assert.equal(serverLabel('2026-12-19T16:30:00Z', den, now, 'USD'), 'Sat Dec 19, 9:30 AM');
  assert.equal(serverLabel('2026-12-17T16:30:00Z', den, now, 'USD'), 'Tomorrow 9:30 AM');
  assert.equal(serverLabel('16:30', den, now, 'USD'), '4:30 PM');
  // the minutes in the email are worked out from the stored HH:MM, never from the line a guest reads
  const fn = readFileSync(new URL('../../supabase/functions/order-notify/index.ts', import.meta.url), 'utf8');
  assert.match(fn, /const label = String\(o\?\.collection_time \|\| ''\)\.trim\(\);/);
  assert.match(fn, /estimated_time: estimatedMinutes\(order, venueTz\)/);
  assert.match(fn, /order\.collection_time, venueTz, new Date\(\), currency\) \|\| 'shortly'/);
});

test('the counter ready text is not one of the campaign texts: pick up in the US, as it was elsewhere', () => {
  const o = { firstName: 'Sam', ref: 'R1247', venueName: 'Test Pizza' };
  assert.equal(counterReadyText(o), 'Hi Sam, your order #R1247 is ready to collect at the counter at Test Pizza.');
  assert.equal(counterReadyText({ ...o, venue: 'GBP' }), counterReadyText(o));
  assert.equal(counterReadyText({ ...o, venue: 'USD' }), 'Hi Sam, your order #R1247 is ready to pick up at the counter at Test Pizza.');
});

test('the shared dates: the UK line is the exact call each screen made, the US one reads the US way', () => {
  for (let i = 0; i < 400; i += 1) {
    const d = new Date(Date.UTC(2026, 0, 1 + i, 12)); const ymd = d.toISOString().slice(0, 10);
    for (const v of ['GBP', 'EUR', undefined]) {
      assert.equal(dayLong(ymd, v), new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(d));
      assert.equal(dayShort(d, v), d.toLocaleDateString('en-GB', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' }));
      assert.equal(opensWords(d, 'Europe/London', v), new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'long', hour: 'numeric', minute: '2-digit', hour12: true }).format(d));
      assert.equal(clockShort(d, 'Europe/London', v), d.toLocaleTimeString('en-GB', { timeZone: 'Europe/London', hour: '2-digit', minute: '2-digit', hour12: false }));
    }
  }
  assert.equal(dayLong('2027-02-04', 'USD'), 'Thursday, February 4');
  assert.equal(dayShort(new Date('2026-12-19T12:00:00Z'), 'USD'), 'Sat Dec 19');
  assert.equal(opensWords(new Date('2026-12-16T18:00:00Z'), 'America/Denver', 'USD'), 'Wednesday 11:00 AM');
  assert.equal(dayLong('', 'USD'), '');
});

test('booking refusals: a US guest reads 10:00 AM, everybody else the line as it was', () => {
  const rules = { serviceStart: '17:00', serviceEnd: '23:00', windowStart: '17:00', windowEnd: '23:00' };
  const at = (say) => bookingTimeRefusal(rules, '2026-12-16', '10:00', { say });
  const uk = at(undefined);
  assert.equal(uk?.code, 'outside_service');
  assert.match(uk.message, /^10:00 is outside service hours\. Open \d\d:\d\d to /);
  assert.deepEqual(at(guestSay('GBP')), uk);
  assert.equal(guestSay('GBP'), undefined);
  assert.equal(guestSay(null), undefined);
  assert.match(at(guestSay('USD')).message, /^10:00 AM is outside service hours\. Open \d{1,2}:\d\d [AP]M to \d{1,2}:\d\d [AP]M/);
  assert.match(guestTimeWords({ code: 'blocked' }, '2026-12-19', guestSay('USD')), / on Sat Dec 19\. /);
  assert.match(guestTimeWords({ code: 'blocked' }, '2026-12-19'), / on Sat 19 Dec\. /);
  assert.equal(guestClosedDayWords(rules, '2026-12-16', guestSay('USD')), guestClosedDayWords(rules, '2026-12-16'));
});

test('closed screens: the hours line', () => {
  const w = [{ open: '11:00', close: '22:00' }]; const two = [{ open: '11:00', close: '14:30' }, { open: '17:00', close: '22:00' }];
  const h = { weekly: { mon: w, tue: w, wed: w, thu: w, fri: w, sat: two, sun: [] } };
  assert.equal(formatHoursPreview(h), 'Mon-Fri 11:00\u201322:00, Sat 11:00\u201314:30 & 17:00\u201322:00, Sun closed');
  assert.equal(formatHoursPreview(h, 'GBP'), formatHoursPreview(h));
  assert.equal(formatHoursPreview(h, 'USD'), 'Mon-Fri 11:00 AM to 10:00 PM, Sat 11:00 AM to 2:30 PM & 5:00 PM to 10:00 PM, Sun closed');
});

test('the order screen: our saved defaults read the US way, a label the venue typed is kept, nothing saved moves', () => {
  const saved = normaliseDisplay({ labels: { ready: 'Come get it' }, sections: newDisplayTemplate().sections });
  assert.equal(saved.labels.collected, DEFAULT_LABELS.collected, 'the stored shape is untouched');
  assert.deepEqual(Object.values(saved.labels).map((l) => boardWords(l, 'USD')), ['Order received', 'Preparing', 'Come get it', 'Picked up']);
  assert.equal(boardWords('Ready to collect', 'USD'), 'Ready to pick up');
  assert.deepEqual(saved.sections.map((s) => boardWords(s.title, 'USD')).slice(0, 2), ['Dine in orders', 'To go and pickup']);
  for (const v of ['GBP', 'EUR', null]) for (const l of [...Object.values(DEFAULT_LABELS), 'Eat in orders', 'Takeaway and collection', 'Collection hatch']) assert.equal(boardWords(l, v), l);
  assert.equal(boardWords('Collection hatch', 'USD'), 'Collection hatch');
  const board = readFileSync(new URL('../surfaces/orderScreen/OrderStatusScreen.jsx', import.meta.url), 'utf8');
  assert.match(board, /venue=\{currency\}/); assert.match(board, /fetchVenueCurrency\(locationKey\)/);
});

test('receipts: the type, the gift card note and the tax word, with every UK line as it was', () => {
  for (const ty of ['collection', 'takeaway', 'dine-in', 'delivery', undefined]) for (const v of ['GBP', 'EUR', null]) assert.equal(receiptOrderType(ty, v), ty);
  assert.equal(receiptOrderType('drive-thru', 'GBP'), 'Drive thru');
  const print = (currency, orderType) => JSON.stringify(buildCustomerReceiptDoc({ location: { name: 'Test Pizza', currency }, check: { ref: 'R1', orderType }, items: [{ name: 'Gift card', qty: 1, price: 10, isGiftCard: true, taxExempt: true, giftCard: {} }], totals: { subtotal: 10, grand: 10 } }, { cols: 42 }).ops);
  assert.match(print('USD', 'collection'), /Pickup/); assert.doesNotMatch(print('USD', 'collection'), /collection|VAT/);
  assert.match(print('USD', 'takeaway'), /To go/);
  assert.match(print('GBP', 'collection'), /collection/); assert.match(print('GBP', 'takeaway'), /takeaway/);
  const inclusive = { breakdown: [{ rate: { type: 'inclusive', rate: 0.2, name: 'Standard' }, tax: 1, net: 5 }], hasExclusiveTax: false };
  const before = JSON.stringify(inclusive);
  assert.equal(taxTermFor(inclusive, 'USD'), 'Sales Tax'); assert.equal(taxTermFor(null, US), 'Sales Tax');
  for (const v of ['GBP', 'EUR', null, undefined]) { assert.equal(taxTermFor(inclusive, v), 'VAT'); assert.equal(taxTermFor({ hasExclusiveTax: true }, v), 'Sales Tax'); }
  assert.equal(JSON.stringify(inclusive), before, 'no amount is touched');
});

test('Cart, and an before a vowel', () => {
  assert.equal(venueText('Add to [[basket]]', US), 'Add to cart');
  assert.equal(cartResetWords(2, 'Provo', 'USD'), 'Your cart (2 items) will start again at Provo.');
  assert.equal(cartResetWords(2, 'Leeds'), 'Your basket (2 items) will start again at Leeds.');
  assert.match(promoRefusalWords({ reason: 'free_item_not_in_basket' }, String, US), /to your cart first/);
  assert.match(promoRefusalWords({ reason: 'free_item_not_in_basket' }, String), /to your basket first/);
  const q = { available: true, belowMinimum: true, minOrderMinor: 1500 };
  assert.equal(deliveryBlockWords(q, { location: US }), 'Minimum order for delivery is 1500. Add more to your cart or choose pickup.');
  assert.equal(deliveryBlockWords(q, { location: { currency: 'GBP' } }), 'Minimum order for delivery is 1500. Add more to your basket or choose collection.');
  assert.equal(venueText('Basket of fries', US), 'Basket of fries', "a dish is the venue's own words");
  assert.deepEqual([aOrAn('appetizer, entree', US), aOrAn('dessert', US), aOrAn('on arrival', 'GBP'), aOrAn('entree')], ['an', 'a', 'a', 'a']);
});
