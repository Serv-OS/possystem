// THE RELEASE CHECK for UK and US words (5.12.310; Peter, 16 Dec 2026: "yes to the words").
// A word only the UK uses must not be typed straight into text a guest reads: mark it
// venueText('Order for [[collection]]', venue) or use venueWord('Collection', venue), and a US venue
// reads its own word. The list is supabase/functions/_shared/venueWords.js.
//
// CHECKED grows with each release of this work (2: Workforce and the staff apps, 3: POS, kitchen and
// Back Office order words, 4: the rest of Back Office). Add the folder there; do not add a second check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { ukWordsIn, ukFormatsIn } from './ukWordScan.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

const CHECKED = [
  // 5.12.310, release 1: what a guest sees, on a screen, on paper, or in a text or an email
  'src/surfaces/online', 'src/surfaces/kiosk', 'src/surfaces/qr', 'src/surfaces/customer', 'src/surfaces/gift',
  'src/surfaces/catering', 'src/surfaces/orderScreen', 'src/surfaces/menu', 'src/surfaces/menuboard',
  'src/surfaces/website/blocks/components', 'src/surfaces/website/ssr', 'src/surfaces/website/hours.js',
  'src/surfaces/website/WebsiteSurface.jsx', 'src/surfaces/waitlist/WaitlistJoinSurface.jsx',
  'src/surfaces/KioskApp.jsx', 'src/surfaces/KioskProductModal.jsx', 'src/surfaces/KioskSurface.jsx',
  'src/surfaces/ReviewSurface.jsx', 'src/surfaces/WifiSurface.jsx', 'src/surfaces/GroupOrderSurface.jsx',
  'src/surfaces/CustomerDisplaySurface.jsx', 'src/surfaces/CustomerBoot.jsx', 'src/surfaces/MenuBoardSurface.jsx',
  'src/components/SmsConsentNote.jsx', 'src/components/ReceiptModal.jsx', 'src/lib/online', 'src/lib/orderScreen',
  'src/lib/waitlist/messages.js', 'src/lib/counterOrder.js', 'src/lib/collectionLabel.js',
  'src/lib/customerRates.js', 'src/lib/kioskVat.js', 'src/lib/kioskNotify.js', 'src/lib/receiptTax.js',
  'src/lib/receiptLines.js', 'src/lib/sendReceipt.js', 'src/lib/printer.js', 'src/lib/printDoc.js',
  'src/lib/openingHours.js', 'src/lib/publicOrder.js', 'src/lib/cardReceipt.js', 'src/lib/loyaltyMultiRedeem.js',
  'supabase/functions/_shared/message-types.ts', 'supabase/functions/_shared/template-resolver.ts',
  'supabase/functions/_shared/bookingGuest.js', 'supabase/functions/_shared/bookingOptimiser.js',
  'supabase/functions/_shared/bookingHost.js', 'supabase/functions/_shared/counterCollect.js',
  'supabase/functions/_shared/collection-label.ts', 'supabase/functions/_shared/marketingDeliver.ts',
  'supabase/functions/send-welcome', 'supabase/functions/send-receipt', 'supabase/functions/order-notify',
  'supabase/functions/booking-widget', 'supabase/functions/booking-reminders', 'supabase/functions/booking-host',
  'supabase/functions/gift-fulfill', 'supabase/functions/gift-resend', 'supabase/functions/review-request',
  'supabase/functions/review-submit', 'supabase/functions/waitlist-sms-inbound', 'supabase/functions/customer-app',
  'supabase/functions/loyalty-otp', 'supabase/functions/wallet-pass', 'supabase/functions/promo-redeem',
  'supabase/functions/form-submit', 'supabase/functions/wifi-capture', 'supabase/functions/marketing-admin',
  'supabase/functions/marketing-campaigns', 'supabase/functions/marketing-compliance',
  'supabase/functions/marketing-domains', 'supabase/functions/marketing-forms',
  'supabase/functions/marketing-preferences', 'supabase/functions/marketing-report',
  'supabase/functions/marketing-run', 'supabase/functions/marketing-segments', 'supabase/functions/marketing-send',
  'supabase/functions/marketing-webhook', 'supabase/functions/marketing-workflows',
];

// [file, words in the line, how many, why it may stay]
const ALLOWED = [
  ['src/surfaces/online/BookingWidget.jsx', 'Authorised', 2, "Adyen's own result code, never shown"],
  ['supabase/functions/booking-widget/index.ts', 'Authorised', 1, "Adyen's own result code, never shown"],
  ['src/surfaces/online/OnlineCheckout.jsx', 'discounted the bill but was NOT', 2, 'a note for the venue in its activity list (release 3)'],
  ['src/surfaces/catering/CateringCheckout.jsx', 'discounted the bill but was NOT', 1, 'a note for the venue in its activity list (release 3)'],
  ['src/surfaces/catering/CateringCheckout.jsx', 'Tax / VAT number', 1, 'the UK side of a label that has its own US words'],
  ['src/surfaces/website/WebsiteSurface.jsx', 'collection', 1, 'a price key, never shown'],
  // "collect" as in earning points, which the US says too
  ['src/surfaces/customer/CustomerPortal.jsx', 'start collecting rewards', 1, 'earning rewards: the same in the US'],
  ['src/surfaces/customer/CustomerPortal.jsx', 'agree to collect rewards', 2, 'earning rewards: the same in the US'],
  ['src/surfaces/customer/CustomerPortal.jsx', 'You collect:', 1, 'earning points: the same in the US'],
  ['src/surfaces/customer/CustomerPortal.jsx', 'points to collect right now', 1, 'earning points: the same in the US'],
  ['src/surfaces/KioskApp.jsx', 'Do you collect rewards?', 1, 'earning rewards: the same in the US'],
  ['src/surfaces/CustomerDisplaySurface.jsx', 'ollect points', 2, 'earning points: the same in the US'],
  ['src/lib/online/deliveryCoverage.js', 'Postcode', 1, 'the UK side of postcodeLabel'],
  ['src/lib/online/orderTiming.js', 'Collection', 1, 'the UK side of pickupWord'],
  ['src/lib/counterOrder.js', 'Counter collect', 1, 'the default name: counterLabel changes it for a US venue'],
  ['src/lib/orderScreen/orderScreenStatus.js', 'Eat in', 1, 'a Back Office tick box (release 3)'],
  ['src/lib/orderScreen/orderScreenStatus.js', 'Takeaway', 1, 'a Back Office tick box (release 3)'],
  ['src/lib/orderScreen/orderScreenStatus.js', 'Collection', 1, 'a Back Office tick box (release 3)'],
  ['src/lib/orderScreen/orderScreenStatus.js', 'Ready to collect', 1, 'our saved default: boardWords changes it on the screen'],
  ['src/lib/orderScreen/orderScreenStatus.js', 'Collected', 1, 'our saved default: boardWords changes it on the screen'],
  ['src/lib/orderScreen/orderScreenStatus.js', 'walk', 1, 'a pattern that reads names platforms send, never shown'],
  ['src/lib/orderScreen/orderScreenStatus.js', 'Keep collected orders', 1, 'a Back Office message (release 4)'],
  ['src/lib/orderScreen/orderScreenStatus.js', 'colour', 3, 'Back Office messages (release 4)'],
  ['src/lib/customerRates.js', 'VAT', 2, 'shown through activeTaxText (VatGateNotice and the checkouts)'],
  ['src/lib/kioskVat.js', 'VAT rates', 2, 'shown through activeTaxText (KioskVatGate)'],
  ['src/lib/receiptTax.js', 'VAT', 3, 'never reached for a US venue: taxTermFor answers Sales Tax first'],
  ['src/lib/sendReceipt.js', '<!-- VAT breakdown -->', 1, 'a comment in the email, never shown'],
  ['src/lib/printDoc.js', 'No VAT', 1, 'the UK side; a US venue prints No tax'],
  ['src/lib/printDoc.js', 'COLLECTION', 1, 'the kitchen ticket, not the guest (release 3)'],
  ['src/lib/printDoc.js', 'COLLECT', 3, 'money to take from the guest: the same in the US'],
  ['src/lib/printDoc.js', 'collect on delivery', 1, 'money to take from the guest: the same in the US'],
  ['src/lib/printDoc.js', 'EAT IN', 1, 'the kitchen ticket, not the guest (release 3)'],
  ['src/lib/printDoc.js', 'Centred text', 1, 'the printer test page, not the guest (release 4)'],
  ['supabase/functions/_shared/message-types.ts', 'Standard VAT (20%)', 2, 'the sample in the Back Office preview'],
  ['supabase/functions/_shared/message-types.ts', 'Collection Point', 1, 'Back Office: the name of a tag'],
  ['supabase/functions/_shared/message-types.ts', 'Sent when a', 3, 'Back Office: what a message is for'],
  ['supabase/functions/_shared/message-types.ts', 'VAT-compliant', 2, 'Back Office: what a message is for'],
  ['supabase/functions/_shared/message-types.ts', 'is ready for collection at', 1, 'the UK text; US_DEFAULTS has the US one'],
  ['supabase/functions/_shared/message-types.ts', 'loyalty programme! You can now', 1, 'US_WORDS_IN changes it'],
  ['supabase/functions/_shared/message-types.ts', 'ancelled', 5, 'US_WORDS_IN changes it, and the name of the message in Back Office'],
  ['supabase/functions/_shared/bookingGuest.js', 'This booking is cancelled.', 1, 'manage.ts changes it for a US guest'],
  ['supabase/functions/_shared/bookingHost.js', 'This payment paid the bill', 1, 'an answer to the host stand (release 3)'],
  ['supabase/functions/order-notify/index.ts', 'is ready for collection at', 1, 'the UK text; a US venue takes the US default'],
  ['supabase/functions/booking-widget/manage.ts', 'goes back to the guest unless the bill uses it', 1, 'a note for the venue on the booking'],
  ['supabase/functions/booking-reminders/index.ts', 'kind must be changed or cancelled', 1, 'an answer to the app, never shown'],
  ['supabase/functions/booking-host/index.ts', 'A pay link can only go to', 1, 'an answer to the host stand (release 3)'],
  ['supabase/functions/loyalty-otp/index.ts', 'not authorised', 2, 'an answer to a Back Office tool, never a guest'],
  ['supabase/functions/marketing-segments/index.ts', 'not in this organisation', 1, 'an answer to Back Office (release 4)'],
];

// Dates and times: [file, words in the line, how many, why it may stay]
const FORMATS_ALLOWED = [
  ['src/surfaces/online/OnlineCheckout.jsx', 'const collectionTimeLabel', 2, 'the stored order time, HH:MM for every venue, never shown as it is'],
  ['src/surfaces/gift/GiftBalanceSurface.jsx', "month: 'short', year: 'numeric'", 1, "'Dec 2026' reads the same in both countries"],
  ['src/surfaces/orderScreen/OrderStatusScreen.jsx', 'return true', 1, 'checks a time zone exists, prints nothing'],
  ['src/surfaces/website/hours.js', 'const wd', 1, 'reads the weekday for a key, prints nothing'],
  ['src/surfaces/GroupOrderSurface.jsx', 'const fmt', 1, 'reads the clock for a sum, prints nothing'],
  ['src/surfaces/GroupOrderSurface.jsx', "weekday: 'long'", 1, 'a weekday name alone: the same in both countries'],
  ['src/lib/orderScreen/orderScreenLayout.js', "'en-US' : 'en-GB'", 1, 'the board clock already picks the US way by the venue time zone'],
  ['src/lib/orderScreen/orderScreenLayout.js', '${date}, ${time}', 1, 'both parts are already written the venue way just above'],
  ['src/lib/printDoc.js', 'sideBySide(', 1, 'the kitchen item sticker, not the guest (release 3)'],
  ['src/lib/openingHours.js', 'const fmt', 1, 'reads the clock for a sum, prints nothing'],
  ['supabase/functions/_shared/bookingGuest.js', 'format(0)', 1, 'checks a time zone exists, prints nothing'],
  ['supabase/functions/_shared/bookingGuest.js', 'const f = new', 1, 'reads the clock for a sum, prints nothing'],
  ['supabase/functions/_shared/bookingGuest.js', "weekday: 'long', day: 'numeric'", 1, 'the UK words; every guest message and page replaces them with dayLong'],
  ['supabase/functions/_shared/bookingHost.js', 'const parts', 1, 'reads the clock for a sum, prints nothing'],
  ['supabase/functions/_shared/bookingHost.js', 'to confirm your table at', 1, 'booking-host passes the date and time already in the venue way'],
  ['supabase/functions/order-notify/index.ts', 'const parts', 1, 'reads the clock for the minutes sum, prints nothing'],
  ['supabase/functions/booking-widget/index.ts', 'const parts', 2, 'reads the clock for a sum, prints nothing'],
  ['supabase/functions/booking-widget/manage.ts', 'const after', 1, 'a note for the venue in its activity list (release 3)'],
  ['supabase/functions/booking-host/index.ts', 'const parts', 2, 'reads the clock for a sum, prints nothing'],
  ['supabase/functions/booking-host/index.ts', "weekday: 'short'", 1, 'an answer to the host stand (release 3)'],
  ['supabase/functions/booking-host/index.ts', 'No table is free for', 1, 'an answer to the host stand (release 3)'],
  ['supabase/functions/gift-fulfill/index.ts', 'Valid until', 1, "'December 2026' reads the same in both countries"],
  ['supabase/functions/gift-resend/index.ts', 'Valid until', 1, "'December 2026' reads the same in both countries"],
  ['supabase/functions/review-request/index.ts', 'const hour', 1, 'reads the hour for a sum, prints nothing'],
];

function filesOf(path, out = []) {
  const full = join(ROOT, path);
  if (statSync(full).isDirectory()) {
    for (const f of readdirSync(full)) if (f !== 'preview') filesOf(`${path}/${f}`, out);
  } else if (/\.(jsx?|ts)$/.test(path) && !/\.test\.|fixture/i.test(path)) out.push(path);
  return out;
}
const read = (file) => readFileSync(join(ROOT, file), 'utf8');

// Every hit that is not on the allowed list, and every allowed entry the code no longer needs.
function sweep(find, allowed) {
  const left = allowed.map((a) => a[2]);
  const bad = [];
  for (const file of CHECKED.flatMap((p) => filesOf(p))) {
    for (const hit of find(read(file), { ts: file.endsWith('.ts') })) {
      const i = allowed.findIndex(([f, words], n) => f === file && left[n] > 0 && hit.text.includes(words));
      if (i >= 0) left[i] -= 1; else bad.push(`${file}:${hit.line}  "${hit.word}"  in  ${hit.text}`);
    }
  }
  return { bad, unused: allowed.filter((_, n) => left[n] > 0).map((a) => `${a[0]}: ${a[1]}`) };
}

test('no UK only word is typed straight into what a guest reads', () => {
  const { bad, unused } = sweep(ukWordsIn, ALLOWED);
  assert.deepEqual(bad, [], `UK only words a US guest would read. Mark them [[like this]] in venueText, or use venueWord:\n${bad.join('\n')}`);
  assert.deepEqual(unused, [], 'these are gone from the code: take them off ALLOWED');
});

test('no date or time a guest reads is written the UK way, or the browser\'s, past venueDates.js', () => {
  const { bad, unused } = sweep(ukFormatsIn, FORMATS_ALLOWED);
  assert.deepEqual(bad, [], `Use venueDates.js (dayLong, dayShort, hhmmText, localeDateString, localeTimeString):\n${bad.join('\n')}`);
  assert.deepEqual(unused, [], 'these are gone from the code: take them off FORMATS_ALLOWED');
});

test('every allowed line says why', () => {
  for (const [file, words, n, why] of [...ALLOWED, ...FORMATS_ALLOWED]) assert.ok(file && words && n > 0 && why.length > 10, `${file}: ${words}`);
});

test('the date and time check catches each kind, and lets the venue way through', () => {
  const kinds = (code, o) => ukFormatsIn(code, o).map((h) => h.word);
  assert.deepEqual(kinds("const a = d.toLocaleDateString('en-GB', { day: 'numeric' });"), ['en-GB']);
  assert.deepEqual(kinds("const a = new Intl.DateTimeFormat('en-GB', {}).format(d);"), ['en-GB']);
  assert.deepEqual(kinds("const a = d.toLocaleDateString(undefined, { day: 'numeric' });"), ["the browser's own format"]);
  assert.deepEqual(kinds('const a = d.toLocaleTimeString();'), ["the browser's own format"]);
  assert.deepEqual(kinds('const a = <b>{booking.time}</b>;'), ['raw time']);
  assert.deepEqual(kinds('const a = `Table at ${bk.start_time}`;'), ['raw time']);
  assert.deepEqual(kinds('const a = `Table at ${String(bk.start_time).slice(0, 5)}`;'), ['raw time']);
  assert.deepEqual(kinds('const a = <b>{w.open} to {w.close}</b>;'), ['raw time', 'raw time']);
  assert.deepEqual(kinds('const a = <input placeholder="DD/MM/YYYY" />;'), ['dd/mm']);
  assert.deepEqual(kinds('const a: string = `At ${o.collection_time}`;', { ts: true }), ['raw time']);
  assert.deepEqual(kinds("const a = <b>{hhmmText(booking.time, venue)} {dayLong(booking.date)}</b>;"), []);
  assert.deepEqual(kinds('const a = order.time && <b>Booked</b>; send({ time: bk.start_time });'), []);
});

test('the check catches a UK word, and lets the right ways through', () => {
  const words = (code, o) => ukWordsIn(code, o).map((h) => h.word);
  assert.deepEqual(words("const a = <div>Ready for collection</div>;"), ['collection']);
  assert.deepEqual(words("const a = <b>{x ? 'Delivery' : 'Collection'}</b>;"), ['Collection']);
  assert.deepEqual(words("const a = <b>{x ? 'delivery' : 'collection'}</b>;"), ['collection'], 'a lone lower case word that is drawn');
  assert.deepEqual(words("const a = `Order is ${x ? 'cancelled' : 'open'}`;"), ['cancelled']);
  assert.deepEqual(words("const a = <input placeholder=\"Postcode\" />;"), ['Postcode']);
  assert.deepEqual(words("throw new Error('Code not recognised');"), ['recognised']);
  assert.deepEqual(words("const m: string = 'Your bill is ready';", { ts: true }), ['bill']);
  assert.deepEqual(words('const a = <b>Ready to collect</b>;'), ['collect']);
  assert.deepEqual(words("const a = 'Collected today';"), ['Collected']);
  assert.deepEqual(words('const a = <button>Add to basket</button>;'), ['basket']);
  assert.deepEqual(words("const a = t('k2.basket.pay'); track('basket_open'); open('basket');"), [], 'keys and events are not words');
  // right: marked, or asked for by name
  assert.deepEqual(words("const a = venueText('Ready for [[collection]]', venue);"), []);
  assert.deepEqual(words("const a = venueWord('Collection', venue);"), []);
  assert.deepEqual(words("const a = activeTaxText('Could not load VAT rates.');"), []);
  // not words on screen: keys, saved values, imports, class names, comparisons
  assert.deepEqual(words("import x from './collection.js'; if (t === 'collection') set({ status: 'cancelled' });"), []);
  assert.deepEqual(words("const a = <div className=\"Bill collection\" />;"), []);
});
