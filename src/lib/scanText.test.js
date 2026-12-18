// src/lib/scanText.test.js (5.12.321): a hand scanner read the same way in the ID check and every
// gift card box, and a gift slip that can be scanned.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { giftCodeFromScan, giftBoxValue, idScanProblem, scanKeyChar } from './scanText.js';
import { buildGiftCardSlipDoc } from './printDoc.js';
import { parseAamva } from './aamva.js';
import { classifyKioskCode } from './kioskCheckout.js';
import { qrSvg, qrSvgDataUrl } from './qrSvg.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const CODE = 'ABCD-EFGH-JKLM-NPQR';
// A made up card in the AAMVA layout (no real person), as aamva.test.js uses.
const CARD = '@\n\x1e\rANSI 636045090002DL00410278ZW03190008DLDAQSAMPLE123456\nDCSDOE\nDDEN\nDACJANE\nDDFN\nDADMARIE\nDDGN\nDCAC\nDCBNONE\nDCDNONE\nDBD01152024\nDBB06301990\nDBA06302029\nDBC2\nDAU066 in\nDAYBRO\nDAG123 MAIN ST\nDAIPROVO\nDAJUT\nDAK846040000\nDCF0000000\nDCGUSA\r';

test('a gift card code is read out of everything a scanner can send', () => {
  for (const s of [
    'ABCDEFGHJKLMNPQR', 'abcdefghjklmnpqr', 'ABCD-EFGH-JKLM-NPQR', 'ABCD EFGH JKLM NPQR', ' ABCD_EFGH_JKLM_NPQR \n',
    'gift:ABCDEFGHJKLMNPQR', 'GIFT;ABCDEFGHJKLMNPQR',
    'https://mozz.serv-os.app/gift/balance?code=ABCDEFGHJKLMNPQR',
    'https://cards.example.com/c/ABCD-EFGH-JKLM-NPQR/',
    'HTTPS://CARDS.EXAMPLE.COM/REDEEM?GC=ABCDEFGHJKLMNPQR&X=1',
    'Card number ABCDEFGHJKLMNPQR thank you',
  ]) assert.equal(giftCodeFromScan(s), CODE, s);
});

test('anything that is not one gift card is not read as one', () => {
  for (const s of ['', 'SRV-22A8HG', 'BDAY-7F3K9', 'ABCDEFGHJKLMNPQ', 'ABCDEFGHJKLMNPQRS', '5012345678900',
    'ABCDEFGHJKLMNPQR and ZZZZYYYYXXXXWWWW', 'https://example.com/menu', CARD]) {
    assert.equal(giftCodeFromScan(s), null, JSON.stringify(s));
  }
});

test('the gift box keeps a scan whole while it arrives, and groups a finished code', () => {
  // One key at a time, as a scanner types a web link: nothing is lost on the way.
  const link = 'https://cards.example.com/c/ABCDEFGHJKLMNPQR';
  let v = '';
  for (const ch of link) v = giftBoxValue(v + ch);
  assert.equal(giftCodeFromScan(v), CODE, `the finished text still holds the code: ${v}`);
  // A typed code.
  v = '';
  for (const ch of 'abcdefghjklmnpqr') v = giftBoxValue(v + ch);
  assert.equal(v, CODE);
  // A promo code stays as typed.
  assert.equal(giftBoxValue('bday-7f3k9'), 'BDAY-7F3K9');
  // Never cut short at 19 characters any more.
  assert.ok(giftBoxValue('https://cards.example.com/c/ABCDEFGHJKLMNPQR').length > 19);
});

test('the ID check reads an ID and names every other code staff might scan', () => {
  assert.equal(idScanProblem(CARD), null);
  assert.equal(parseAamva(CARD).ok, true);
  assert.match(idScanProblem('SRV-22A8HG'), /loyalty code/);
  assert.match(idScanProblem('loyalty:SRV-22A8HG'), /loyalty code/);
  assert.match(idScanProblem('ABCD-EFGH-JKLM-NPQR'), /gift card/);
  assert.match(idScanProblem('https://example.com'), /web link/);
  assert.match(idScanProblem('SAMPLE123456'), /small barcode/);
  assert.match(idScanProblem('what is this ~~ text'), /not the ID barcode/);
  for (const s of ['SRV-22A8HG', 'SAMPLE123456', 'xyz zzz']) assert.match(idScanProblem(s), /back of the ID/);
});

test('scanner keys: characters and line breaks count, shortcuts and Shift do not', () => {
  assert.equal(scanKeyChar({ key: 'A' }), 'A');
  assert.equal(scanKeyChar({ key: '@' }), '@');
  assert.equal(scanKeyChar({ key: ' ' }), ' ');
  assert.equal(scanKeyChar({ key: 'Enter' }), '\n');
  assert.equal(scanKeyChar({ key: 'Tab' }), '\n');
  assert.equal(scanKeyChar({ key: 'Shift' }), null);
  assert.equal(scanKeyChar({ key: 'Unidentified' }), null);
  assert.equal(scanKeyChar({ key: 'v', ctrlKey: true }), null);
  assert.equal(scanKeyChar({ key: 'v', metaKey: true }), null);
  assert.equal(scanKeyChar(null), null);
});

test('the gift slip prints the code as a QR code the scanner reads', () => {
  const doc = buildGiftCardSlipDoc({
    location: { name: 'Coffee Boy', currency: 'GBP' },
    card: { code: CODE, balance_minor: 2000, currency: 'GBP' },
    check: { ref: 'R42' },
  }, { cols: 42 });
  const qr = doc.ops.filter((o) => o.t === 'qr');
  assert.equal(qr.length, 1);
  assert.equal(qr[0].text, 'ABCDEFGHJKLMNPQR');
  assert.equal(giftCodeFromScan(qr[0].text), CODE, 'the QR reads back as the card');
  // No code, no QR.
  const none = buildGiftCardSlipDoc({ location: { name: 'X' }, card: { code: '', balance_minor: 0 }, check: {} }, { cols: 42 });
  assert.equal(none.ops.filter((o) => o.t === 'qr').length, 0);
});

test('every gift box and the ID check use the shared scanner reader', () => {
  const activate = read('src/components/GiftActivateModal.jsx');
  const checkout = read('src/surfaces/CheckoutModal.jsx');
  const split = read('src/components/SplitModal.jsx');
  const kiosk = read('src/surfaces/KioskApp.jsx');
  const age = read('src/components/AgeIdScanModal.jsx');
  for (const [name, src] of [['activate', activate], ['checkout', checkout], ['split', split]]) {
    assert.match(src, /useScanBurst\(/, `${name}: hears a scan when the box has lost the cursor`);
    assert.match(src, /giftCodeFromScan\(/, `${name}: reads the code out of the scan`);
    assert.match(src, /giftBoxValue\(e\.target\.value[,)]/, `${name}: the box keeps the scan whole`);
  }
  assert.doesNotMatch(activate, /maxLength=\{19\}/, 'activate: no 19 character cut');
  assert.doesNotMatch(checkout, /placeholder="Gift card or promo code"\s*maxLength/, 'checkout: no 19 character cut');
  assert.doesNotMatch(split, /maxLength=\{23\}/, 'split: no 23 character cut');
  assert.match(kiosk, /giftCodeFromScan\(typed\)/, 'kiosk: reads the code out of the scan');
  assert.match(age, /useScanBurst\(onScanText, \{[^}]*takeInInputs: true/, 'ID check: takes every key and the cursor');
  assert.match(age, /idScanProblem\(text\)/, 'ID check: says which code was scanned');
  assert.doesNotMatch(age, /addEventListener\('keydown'/, 'ID check: no second key reader of its own');
  assert.match(read('src/surfaces/gift/GiftBalanceSurface.jsx'), /QRCode\.toDataURL\(clean/, 'an e-gift card shows as a QR code on the balance page');
});

test('a promo code with 16 letters and digits is never rewritten (review finding)', () => {
  // The promo generator makes codes like WELCOMEBACK-7F3K9: 16 letters and digits, matched as written.
  let v = '';
  for (const ch of 'welcomeback-7f3k9') v = giftBoxValue(v + ch, { group: false });
  assert.equal(v, 'WELCOMEBACK-7F3K9', 'the checkout box keeps it as typed');
  v = '';
  for (const ch of 'welcomeback7f3k9') v = giftBoxValue(v + ch, { group: false });
  assert.equal(v, 'WELCOMEBACK7F3K9');
  // The new design kiosk: the promo leg gets the text as entered, the gift leg the card code.
  const k = classifyKioskCode(' welcomeback-7f3k9 ');
  assert.equal(k.code, 'WELCOMEBACK-7F3K9');
  const link = classifyKioskCode('https://cards.example.com/c/ABCDEFGHJKLMNPQR');
  assert.equal(link.stripped, 'ABCDEFGHJKLMNPQR');
  assert.equal(link.giftCandidate, true);
  // The old kiosk and the POS checkout send the promo leg what was typed.
  const kiosk = read('src/surfaces/KioskApp.jsx');
  assert.doesNotMatch(kiosk, /tryPromoCode\(code, token\)/, 'old kiosk: promo uses the typed text');
  const checkout = read('src/surfaces/CheckoutModal.jsx');
  assert.match(checkout, /giftBoxValue\(e\.target\.value, \{ group: false \}\)/, 'checkout box never regroups');
  assert.match(checkout, /if \(fromScan && \/\[:\/\?=&\.\]\/\.test\(raw\)\) setCode\(fromScan\)/, 'only a link is replaced by its code');
  assert.match(checkout, /onPromoCode\?\.\(raw\.toUpperCase\(\)\)/, 'the promo leg gets the text as written');
});

test('the every Nth sale ID form and the order screen hear the scanner too', () => {
  const c21 = read('src/components/Challenge21Modal.jsx');
  assert.match(c21, /useScanBurst\(fillFromScan/, 'the form hears a scan');
  assert.match(c21, /onChange=\{e => fromBox\(e\.target\.value, setFirstName\)\}/, 'a scan typed into First name is read');
  assert.doesNotMatch(c21, /autoFocus value=\{firstName\}/, 'First name no longer takes the cursor, so a scan is not typed into it');
  assert.match(c21, /idVerdict\(c, venueToday\(\), legalDrinkingAge\(\)\)/, 'the age is shown');
  const app = read('src/App.jsx');
  assert.match(app, /if \(giftCodeFromScan\(raw\)\) useStore\.getState\(\)\.openGiftBalance\?\.\(raw\)/, 'a gift card scanned on the order screen opens its balance');
  assert.match(app, /That is an ID\. Scan it when the ID check opens\./);
  assert.match(read('src/lib/useCardScan.js'), /timer = setTimeout\(flush, 60\)/, 'a licence is read once, not once per line');
  assert.match(read('src/lib/useScanBurst.js'), /maxKeyGapMs > 0 && now - lastAt > maxKeyGapMs/, 'slow hand typing is not a scan');
  assert.match(read('src/components/AgeIdScanModal.jsx'), /maxKeyGapMs: 0/, 'a slow scanner is never cut at the ID check');
  assert.doesNotMatch(read('src/components/GiftActivateModal.jsx'), /normaliseGiftCode\(/, 'no strip everything fallback');
});

test('the voucher and the customer portal card carry a QR code', () => {
  const svg = qrSvg('ABCDEFGHJKLMNPQR', 110);
  assert.match(svg, /^<svg [^>]*width="110"/);
  assert.match(svg, /<path d="M/);
  assert.equal(qrSvg(''), '');
  assert.match(qrSvgDataUrl('ABCDEFGHJKLMNPQR'), /^data:image\/svg\+xml/);
  assert.match(read('src/backoffice/sections/GiftCards.jsx'), /qrSvg\(qrCodeOnly, 110\)/);
  assert.match(read('src/surfaces/customer/CustomerPortal.jsx'), /qrSvgDataUrl\(/);
  assert.match(read('src/surfaces/kiosk/KioskCodeCard.jsx'), /maxLength=\{400\}/, 'the kiosk box never cuts a scanned link');
});
