// 5.12.313 (release 3 of the UK and US words): the POS, the kitchen and the paper. Every UK line is pinned
// letter for letter; a US venue reads To go, Pickup, Dine in, Check and Canceled, and nothing saved moves.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { buildFireCourseTicketDoc, buildItemStickerDoc, buildKitchenTicketDoc, buildCustomerReceiptDoc } from './printDoc.js';
import { KDS_TYPES, KDS_TYPE_KEYS, buildTicketMeta, parseLegacyTicket, ticketView, normaliseOrderType } from './kds/kdsTicket.js';
import { orderTypeLabelOf, orderTypeFallbackMessage, ORDER_TYPE_KEYS } from './productionRouting.js';
import { declineMessage } from './declineMessage.js';
import { amountMismatchCopy } from './payments/amountMismatchCopy.js';
import { NEXT_STEP_LABEL, nextStepLabel } from './orderNextStep.js';
import { notSoldAsWords, soldAsSummary, SOLD_AS_TYPES, soldAsKey } from './soldAs.js';
import { orderVoidLabel } from './voidRules.js';
import { filterNav, NAV_IA, routeLabel } from './boSections.js';
import { PRICE_TYPE_WORDS } from './msm/msmWords.js';
import { TILL_VAT_WORDS } from './tillVatGate.js';
import { activeOrderType, activeTicketLabel, activeWord, activeWordsIn, orderTypeText, receiptOrderType, ticketLabel, venueWord } from './venueWords.js';
import { active12h, storedTime } from './venueDates.js';
import { FLAG_CANCELLED_AFTER_FIRE, advanceStatusLabel } from './ezcaterCatering.js';
import { mismatchAlert, healNote } from '../../supabase/functions/_shared/readerTip.js';
import { lateMoneyAlert } from '../../supabase/functions/_shared/readerLock.js';

const store = {};
globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
const at = (cur) => { if (cur) store['rpos-active-currency'] = cur; else delete store['rpos-active-currency']; };
beforeEach(() => at(null));
after(() => { delete globalThis.localStorage; });
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const lines = (doc) => doc.ops.filter((o) => o.t === 'text').map((o) => o.s);
const ELSEWHERE = ['GBP', 'EUR', null];
const items = [{ name: 'Test Margherita', qty: 1, course: 1, fired: true }];

test('a kitchen ticket made from the label the POS saved: To go at a US venue, the label itself elsewhere', () => {
  const head = (table, delivery) => lines(buildKitchenTicketDoc({ table, items, sentAt: 0, delivery }));
  for (const cur of ELSEWHERE) {
    at(cur);
    for (const t of ['Takeaway · Sam', 'Collection · Ann', 'takeaway', 'collection', 'Drive thru · Joe']) assert.ok(head(t).includes(t), `${t} at ${cur}`);
    assert.ok(head('HubRise HR-1', { serviceType: 'collection', paid: true }).includes('COLLECTION  ·  PAID'));
    assert.ok(head('HubRise HR-1', { serviceType: 'eat_in', paid: true }).includes('EAT IN  ·  PAID'));
  }
  at('USD');
  assert.ok(head('Takeaway · Sam').includes('To go · Sam'));
  assert.ok(head('Collection · Ann').includes('Pickup · Ann'));
  assert.ok(head('takeaway').includes('To go'));
  assert.ok(head('HubRise HR-1', { serviceType: 'collection', paid: true }).includes('PICKUP  ·  PAID'));
  assert.ok(head('HubRise HR-1', { serviceType: 'eat_in', paid: true }).includes('DINE IN  ·  PAID'));
  assert.ok(lines(buildFireCourseTicketDoc({ table: 'collection', courseNum: 2, sentAt: 0 })).includes('Pickup'));
  // a table, and a person, keep their own names
  assert.ok(head('T4').includes('TABLE T4'));
  for (const t of ['Collection Jones', 'Takeaway counter', 'Bar · Takeaway Tim']) assert.equal(ticketLabel(t, 'USD'), t);
  assert.equal(ticketLabel('Takeaway · Collection Jones', 'USD'), 'To go · Collection Jones');
});

test('every changed word on a ticket is no wider than the paper: 42 and 32 columns, half when double', () => {
  at('USD');
  for (const cols of [42, 32]) {
    for (const w of ['To go', 'Pickup', 'Dine in', 'Drive thru']) assert.ok(w.length <= cols / 2);
    for (const channel of ['till', 'online', 'qr', 'kiosk']) {
      const first = lines(buildItemStickerDoc({ meta: { channel, orderType: 'takeaway', customerName: 'Sam' }, item: items[0], index: 1, total: 3, sentAt: 0 }, { cols }))[0];
      assert.equal(first.length, cols, 'the sticker header fills the line and no more');
      assert.match(first, /To go\s+1 of 3$/);
    }
  }
  at('GBP');
  assert.match(lines(buildItemStickerDoc({ meta: { channel: 'online', orderType: 'takeaway' }, item: items[0], index: 1, total: 3, sentAt: 0 }))[0], /^Online ordering · Take away\s+1 of 3$/);
});

test('a printed check with no table: a channel order saved as Collection prints Pickup in the US', () => {
  const doc = (orderType, currency) => lines(buildCustomerReceiptDoc({ location: { name: 'V', currency }, check: { ref: 'R35', orderType }, items, totals: { grand: 5 } })).concat(buildCustomerReceiptDoc({ location: { name: 'V', currency }, check: { ref: 'R35', orderType }, items, totals: { grand: 5 } }).ops.filter((o) => o.t === 'twoCol').map((o) => o.l));
  assert.ok(doc('Collection', 'USD').includes('Pickup')); assert.ok(doc('collection', 'USD').includes('Pickup'));
  assert.ok(doc('Collection', 'GBP').includes('Collection')); assert.ok(doc('collection', 'GBP').includes('collection'));
});

test('the kitchen screen: the badge changes, the type key, the saved meta and the filter do not', () => {
  const row = { id: 'k', table: 'Takeaway · Sam', server: 'Ann', items, sentAt: 0 };
  at('GBP'); const uk = JSON.stringify(ticketView(row)); assert.equal(ticketView(row).type.label, 'TAKEAWAY'); assert.equal(KDS_TYPES.collection.legend, 'Collection');
  const meta = JSON.stringify(buildTicketMeta({ channel: 'till', orderType: 'takeaway' })); const keys = [...KDS_TYPE_KEYS];
  at('USD'); assert.equal(ticketView(row).type.label, 'TO GO'); assert.equal(KDS_TYPES.collection.label, 'PICKUP');
  assert.equal(ticketView(row).typeKey, 'takeaway'); assert.equal(ticketView(row).headline, 'Sam'); assert.equal(ticketView(row).table, 'Takeaway · Sam');
  assert.equal(JSON.stringify(buildTicketMeta({ channel: 'till', orderType: 'takeaway' })), meta); assert.deepEqual(KDS_TYPE_KEYS, keys);
  assert.equal(parseLegacyTicket({ table_label: 'Collection · Ann' }).orderType, 'collection');
  for (const w of ['To go', 'Pickup', 'takeaway', 'collection']) if (normaliseOrderType(w)) assert.ok(['takeaway', 'collection'].includes(normaliseOrderType(w)));
  at('EUR'); assert.equal(JSON.stringify(ticketView(row)), uk);
});

test('print routing: the words change, the route keys never do', () => {
  assert.deepEqual(ORDER_TYPE_KEYS, ['dine-in', 'takeaway', 'collection', 'delivery', 'drive-thru']);
  for (const cur of ELSEWHERE) { at(cur); assert.equal(orderTypeLabelOf('dine-in'), 'Eat in'); assert.equal(orderTypeFallbackMessage('takeaway'), 'No center for these items takes Takeaway. They went to every center that matches the category.'); }
  at('USD'); assert.equal(orderTypeLabelOf('dine-in'), 'Dine in'); assert.equal(orderTypeLabelOf('takeaway'), 'To go'); assert.equal(orderTypeLabelOf('nope'), null);
});

test('an order type drawn from its code: exactly the code outside the US', () => {
  for (const cur of ELSEWHERE) for (const t of ['dine-in', 'takeaway', 'collection', 'drive-thru', 'counter', 'zz', '', null, undefined]) { at(cur); assert.equal(activeOrderType(t), t); assert.equal(activeTicketLabel('takeaway'), 'takeaway'); }
  assert.deepEqual(['dine-in', 'takeaway', 'collection', 'delivery', 'drive-thru'].map((t) => orderTypeText(t, 'USD')), ['Dine in', 'To go', 'Pickup', 'Delivery', 'Drive thru']);
  assert.equal(receiptOrderType('takeaway', 'GBP'), 'takeaway');
  assert.equal(venueWord('pre-authorised', 'USD'), 'pre-authorized'); assert.equal(venueWord('Re-authorising', 'USD'), 'Re-authorizing'); assert.equal(venueWord('pre-authorised', 'GBP'), 'pre-authorised');
});

test('paying: check and canceled in the US; the bank\'s own reason is never reworded', () => {
  at('USD');
  assert.equal(declineMessage('cancelled', 'aborted').title, 'Payment canceled');
  assert.equal(declineMessage('some cancelled looking bank text xyz').title, 'Payment canceled');
  assert.equal(declineMessage('a colour problem').advice, 'a colour problem', "Adyen's words as they came");
  assert.equal(amountMismatchCopy({ reportedMinor: 700, billMinor: 600, currency: 'USD' }).title, 'Card amount differs from the check');
  assert.match(TILL_VAT_WORDS.missing, /^Tax rates have not loaded/);
  at('GBP');
  assert.equal(declineMessage('cancelled').title, 'Payment cancelled'); assert.equal(amountMismatchCopy({}).title, 'Card amount differs from the bill'); assert.match(TILL_VAT_WORDS.missing, /^VAT rates have not loaded/);
});

test('card machine notes follow the money they are about; the note the next run reads back never changes', () => {
  const p = { kind: 'refuse', reason: 'not_a_tip', ref: 'R3618', reportedMinor: 500, chargeMinor: 700 };
  assert.match(mismatchAlert({ ...p, currency: 'USD' }).body, /the check was \$7\.00\..*at the check amount.*took less than the check/);
  assert.match(mismatchAlert({ ...p, currency: 'GBP' }).body, /the bill was £7\.00\..*at the bill amount.*took less than the bill/);
  assert.equal(mismatchAlert(p).body, mismatchAlert({ ...p, currency: 'GBP' }).body);
  assert.match(lateMoneyAlert({ amountMinor: 1250, currency: 'USD' }).title, /after it was canceled/); assert.match(lateMoneyAlert({ amountMinor: 1250, currency: 'EUR' }).title, /after it was cancelled/);
  assert.match(healNote({ tipMinor: 1, psp: 'P', amountMinor: 2, billMinor: 1 }), /took 2, bill 1\)/);
  const ev = read('supabase/functions/adyen-terminal-events/index.ts'); const ch = read('supabase/functions/adyen-terminal-charge/index.ts');
  for (const src of [ev, ch]) assert.match(src, /\? '\$' : '£'/);
  assert.equal((ev.match(/`[^`]*£\$\{/g) || []).filter((l) => !/charge kick/.test(l) && !/split £/.test(l)).length, 0, 'no prompt on the card machine is written with a fixed pound sign');
});

test('order buttons, sold as, voids and the menu', () => {
  for (const cur of ELSEWHERE) {
    at(cur); assert.equal(NEXT_STEP_LABEL.ready, 'Mark collected →'); assert.equal(orderVoidLabel({ orderType: 'takeaway', ref: 'R35' }), 'Takeaway R35');
    assert.equal(notSoldAsWords({ name: 'Wine' }, 'takeaway', activeWord), 'Wine is not available for Takeaway.'); assert.equal(PRICE_TYPE_WORDS.collection, 'Collection');
    assert.equal(routeLabel('wastage', 'Wastage', {}), 'Wastage');
  }
  at('USD'); assert.equal(nextStepLabel('ready'), 'Mark picked up →'); assert.equal(orderVoidLabel({ orderType: 'takeaway', customer: { name: 'Sam' } }), 'To go · Sam');
  assert.equal(notSoldAsWords({ name: 'Takeaway box' }, 'collection', activeWord), 'Takeaway box is not available for Pickup.', 'a product keeps its name');
  assert.equal(soldAsSummary({ visibility: { notSoldAs: ['takeaway'] } }, activeWord), 'Not for To go'); assert.equal(PRICE_TYPE_WORDS.dineIn, 'Dine in');
  assert.deepEqual(SOLD_AS_TYPES, ['dine-in', 'takeaway', 'collection', 'delivery', 'drive-thru']); assert.equal(soldAsKey('pickup'), 'collection');
  assert.equal(routeLabel('wastage', 'Wastage', {}), 'Waste'); assert.ok(JSON.stringify(filterNav(NAV_IA, { role: 'owner' })).includes('["wastage","Waste"]'));
});

test('what is saved stays as it was: labels, reasons, pickup times and the menu a POS starts from', () => {
  const st = read('src/store/index.js');
  assert.match(st, /const walkInTypeLabel = \(t\) => t === 'drive-thru' \? 'Drive thru' : `\$\{t\.charAt\(0\)\.toUpperCase\(\)\}\$\{t\.slice\(1\)\}`;/);
  assert.match(st, /cancelBooking\?\.\(b\.id, \{ reason: 'cancelled at the table' \}\)/);
  assert.match(st, /_reverseTerminalJobGift\(_jobId, _claimedKeys, 'Card machine payment cancelled at the POS'\)/);
  assert.match(st, /slots\.push\(\{ value:t\.toISOString\(\), label:t\.toLocaleTimeString\('en-GB', opts\)/);
  assert.match(read('src/lib/bookings/standRules.js'), /CANCEL_REASONS = \['Guest asked', 'Venue cancelled', 'Duplicate booking', 'Other'\]/);
});

test('the POS screen asks for the country once, not once a button', () => {
  const pos = read('src/surfaces/POSSurface.jsx');
  assert.match(pos, /const usVenue = activeUsWords\(\);/); assert.match(pos, /Not for \{notForWord\}/);
  const grid = pos.slice(pos.indexOf('data-not-sold-as'), pos.indexOf('data-not-sold-as') + 4000);
  assert.doesNotMatch(grid, /active(Word|Text|UsWords)\(/, 'no word is looked up for each tile');
});

test('a saved pickup time reads 6:30 PM in the US; one typed by hand is never called AM, and the UK is untouched', () => {
  assert.equal(storedTime('18:30', 'USD'), '6:30 PM'); assert.equal(storedTime('18:30:00', 'USD'), '6:30 PM');
  for (const v of ['6:30 PM', '6:30', 'ASAP', 'after 7', '', null, undefined]) assert.equal(storedTime(v, 'USD'), v);
  for (const cur of ['GBP', 'EUR']) for (const v of ['18:30', '18:30:00', '6:30 PM', '6:30', 'ASAP', '', null, undefined]) assert.equal(storedTime(v, cur), v);
});

test('a box made for 17:30 is made wider for 12:30 PM, at a US venue only', () => {
  const boxes = [
    ['src/surfaces/bookings/ServiceScreen.jsx', 'width: active12h() ? 62 : 40,'],
    ['src/surfaces/bookings/DiaryScreen.jsx', "gridTemplateColumns: `${active12h() ? 78 : 58}px minmax(150px, 1fr) 62px 100px 104px 64px minmax(220px, 340px) 20px`"],
    ['src/surfaces/POSSurface.jsx', "gridTemplateColumns: usVenue ? '68px 1fr auto' : '60px 1fr auto'"],
    ['src/backoffice/sections/reports/BookingsReport.jsx', '110px ${active12h() ? 84 : 60}px 1.4fr 60px 100px 110px 120px 110px'],
    ['src/backoffice/sections/reports/BookingPaymentsReport.jsx', "}100px 96px 110px 1.3fr 80px 100px 70px 90px 78px 86px`"],
  ];
  for (const [file, box] of boxes) assert.ok(read(file).includes(box), `${file}: the UK width is the one it always had`);
  at('USD'); assert.equal(active12h(), true);
  for (const cur of ELSEWHERE) { at(cur); assert.equal(active12h(), false, `${cur} keeps the 24 hour box`); }
});

test('the order type window: To go is taken now, Pickup is ordered ahead, and the UK lines are the same letters', () => {
  const src = read('src/components/OrderTypeModal.jsx');
  assert.ok(src.includes("activeUsWords() ? 'Customer takes it with them: name, then time or ASAP' : 'Customer will collect \u2014 provide name and collection time'"));
  assert.ok(src.includes("activeUsWords() ? 'Ordered ahead for pickup: name, then time or ASAP' : 'Pre-ordered collection \u2014 name and time required'"));
  assert.match(src, /const asksNothing = \(type\) => usVenue && takeawayMode === 'none'/, 'the line asks for nothing when the next step does, at a US venue only');
});

test('a canceled ezCater order: the flag saved on it never moves, only what is drawn', () => {
  assert.equal(FLAG_CANCELLED_AFTER_FIRE, 'Cancelled on ezCater after it went to the kitchen: stop this order');
  const shown = (t) => activeWordsIn(t, ['Cancelled']);
  at('USD'); assert.equal(shown(FLAG_CANCELLED_AFTER_FIRE), 'Canceled on ezCater after it went to the kitchen: stop this order'); assert.equal(shown(advanceStatusLabel({ status: 'cancelled' })), 'Canceled');
  for (const cur of ELSEWHERE) { at(cur); assert.equal(shown(FLAG_CANCELLED_AFTER_FIRE), FLAG_CANCELLED_AFTER_FIRE); assert.equal(shown(advanceStatusLabel({ status: 'cancelled' })), 'Cancelled'); }
  const hub = read('src/surfaces/OrdersHub.jsx');
  assert.equal((hub.match(/\{activeWordsIn\(ezcaterFlagText\((?:view)?[oO]rder\), \['Cancelled'\]\)\}/g) || []).length, 2);
});

test('money notes in the activity feed: dollars at a US venue, and the pound everywhere it was', () => {
  const note = read('src/store/index.js').split('\n').find((l) => l.includes('captured on the terminal but the sale record'));
  assert.ok(note.includes("${activeUsWords() ? '$' : '\u00a3'}${((job.charge_minor ?? 0) / 100).toFixed(2)} captured on the terminal"));
  assert.ok(read('src/lib/activity.js').includes("bits.push((activeUsWords() ? '$' : '\u00a3') + total.toFixed(2));"));
});
