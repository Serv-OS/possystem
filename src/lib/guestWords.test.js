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
import { ukWordsIn } from './ukWordScan.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

const CHECKED = [
  // 5.12.310, release 1: what a guest sees
  'src/surfaces/online', 'src/surfaces/kiosk', 'src/surfaces/qr', 'src/surfaces/customer', 'src/surfaces/gift',
  'src/surfaces/catering', 'src/surfaces/orderScreen', 'src/surfaces/menu', 'src/surfaces/menuboard',
  'src/surfaces/website/blocks/components', 'src/surfaces/website/ssr', 'src/surfaces/website/hours.js',
  'src/surfaces/website/WebsiteSurface.jsx', 'src/surfaces/waitlist/WaitlistJoinSurface.jsx',
  'src/surfaces/KioskApp.jsx', 'src/surfaces/KioskProductModal.jsx', 'src/surfaces/KioskSurface.jsx',
  'src/surfaces/ReviewSurface.jsx', 'src/surfaces/WifiSurface.jsx', 'src/surfaces/GroupOrderSurface.jsx',
  'src/surfaces/CustomerDisplaySurface.jsx', 'src/surfaces/CustomerBoot.jsx', 'src/surfaces/MenuBoardSurface.jsx',
  'src/components/SmsConsentNote.jsx',
  'src/lib/online', 'src/lib/counterOrder.js', 'src/lib/collectionLabel.js', 'src/lib/customerRates.js',
  'src/lib/kioskVat.js', 'src/lib/receiptTax.js', 'src/lib/receiptLines.js', 'src/lib/sendReceipt.js', 'src/lib/printer.js',
  'supabase/functions/_shared/message-types.ts', 'supabase/functions/_shared/template-resolver.ts',
  'supabase/functions/_shared/bookingGuest.js', 'supabase/functions/_shared/counterCollect.js',
  'supabase/functions/send-welcome', 'supabase/functions/send-receipt', 'supabase/functions/order-notify',
  'supabase/functions/booking-widget', 'supabase/functions/booking-reminders', 'supabase/functions/gift-fulfill',
  'supabase/functions/review-request', 'supabase/functions/review-submit', 'supabase/functions/waitlist-sms-inbound',
  'supabase/functions/customer-app', 'supabase/functions/marketing-preferences', 'supabase/functions/wifi-capture',
];

// [file, words in the line, how many, why it may stay]
const ALLOWED = [
  ['src/surfaces/online/BookingWidget.jsx', 'Authorised', 2, "Adyen's own result code, never shown"],
  ['src/surfaces/online/OnlineCheckout.jsx', 'discounted the bill but was NOT', 2, 'a note for the venue in its activity list (POS release)'],
  ['src/surfaces/catering/CateringCheckout.jsx', 'discounted the bill but was NOT', 1, 'a note for the venue in its activity list (POS release)'],
  ['src/surfaces/catering/CateringCheckout.jsx', 'Tax / VAT number', 1, 'the UK side of a label that has its own US words'],
  ['src/surfaces/website/WebsiteSurface.jsx', 'collection', 1, 'a price key, never shown'],
  ['src/lib/online/deliveryCoverage.js', 'Postcode', 1, 'the UK side of postcodeLabel'],
  ['src/lib/online/orderTiming.js', 'Collection', 1, 'the UK side of pickupWord'],
  ['src/lib/customerRates.js', 'VAT', 2, 'shown through activeTaxText (VatGateNotice and the checkouts)'],
  ['src/lib/kioskVat.js', 'VAT rates', 2, 'shown through activeTaxText (KioskVatGate)'],
  ['src/lib/receiptTax.js', 'VAT', 3, 'the receipt picks VAT or Sales Tax by how the tax was charged'],
  ['src/lib/sendReceipt.js', '<!-- VAT breakdown -->', 1, 'a comment in the email, never shown'],
  ['supabase/functions/_shared/message-types.ts', 'Standard VAT (20%)', 2, 'the sample in the Back Office preview'],
  ['supabase/functions/_shared/message-types.ts', 'Collection Point', 1, 'Back Office: the name of a tag'],
  ['supabase/functions/_shared/message-types.ts', 'Sent when a', 3, 'Back Office: what a message is for'],
  ['supabase/functions/_shared/message-types.ts', 'VAT-compliant', 2, 'Back Office: what a message is for'],
  ['supabase/functions/_shared/message-types.ts', 'is ready for collection at', 1, 'the UK text; US_DEFAULTS has the US one'],
  ['supabase/functions/_shared/message-types.ts', 'loyalty programme! You can now', 1, 'US_WORDS_IN changes it'],
  ['supabase/functions/_shared/message-types.ts', 'ancelled', 5, 'US_WORDS_IN changes it, and the name of the message in Back Office'],
  ['supabase/functions/_shared/bookingGuest.js', 'This booking is cancelled.', 1, 'manage.ts changes it for a US guest'],
  ['supabase/functions/order-notify/index.ts', 'is ready for collection at', 1, 'the UK text; a US venue takes the US default'],
  ['supabase/functions/booking-widget/index.ts', 'Authorised', 1, "Adyen's own result code, never shown"],
  ['supabase/functions/booking-widget/manage.ts', 'goes back to the guest unless the bill uses it', 1, 'a note for the venue on the booking'],
  ['supabase/functions/booking-reminders/index.ts', 'kind must be changed or cancelled', 1, 'an answer to the app, never shown'],
];

function filesOf(path, out = []) {
  const full = join(ROOT, path);
  if (statSync(full).isDirectory()) {
    for (const f of readdirSync(full)) if (f !== 'preview') filesOf(`${path}/${f}`, out);
  } else if (/\.(jsx?|ts)$/.test(path) && !/\.test\.|fixture/i.test(path)) out.push(path);
  return out;
}
const scan = (file, code = readFileSync(join(ROOT, file), 'utf8')) => ukWordsIn(code, { ts: file.endsWith('.ts') });

test('no UK only word is typed straight into what a guest reads', () => {
  const left = ALLOWED.map((a) => a[2]);
  const bad = [];
  for (const file of CHECKED.flatMap((p) => filesOf(p))) {
    for (const hit of scan(file)) {
      const i = ALLOWED.findIndex(([f, words], n) => f === file && left[n] > 0 && hit.text.includes(words));
      if (i >= 0) left[i] -= 1; else bad.push(`${file}:${hit.line}  "${hit.word}"  in  ${hit.text}`);
    }
  }
  assert.deepEqual(bad, [], `UK only words a US guest would read. Mark them [[like this]] in venueText, or use venueWord:\n${bad.join('\n')}`);
  const unused = ALLOWED.filter((_, n) => left[n] > 0).map((a) => `${a[0]}: ${a[1]}`);
  assert.deepEqual(unused, [], 'these are gone from the code: take them off ALLOWED');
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
  // right: marked, or asked for by name
  assert.deepEqual(words("const a = venueText('Ready for [[collection]]', venue);"), []);
  assert.deepEqual(words("const a = venueWord('Collection', venue);"), []);
  assert.deepEqual(words("const a = activeTaxText('Could not load VAT rates.');"), []);
  // not words on screen: keys, saved values, imports, class names, comparisons
  assert.deepEqual(words("import x from './collection.js'; if (t === 'collection') set({ status: 'cancelled' });"), []);
  assert.deepEqual(words("const a = <div className=\"Bill collection\" />;"), []);
});
