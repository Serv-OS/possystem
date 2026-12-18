// src/lib/scanText.js (5.12.321)
//
// WHAT A HAND SCANNER SENDS, READ THE SAME WAY IN EVERY BOX.
//
// Peter, 18 Dec 2026: "2 other places where a scanner could be used right now they don't work:
// ID checks for driving licences, gift cards. Make it so when those boxes are open scanning them
// with the QR code scanner works."
//
// A USB or Bluetooth scanner "types" what it reads and presses Enter. Three things broke that:
//   - the gift boxes cut the text at 19 characters and threw away every ':' '/' '?' '=', so a card
//     whose barcode holds a web link or "gift:CODE" arrived as junk;
//   - the ID check only heard keys when nothing on the screen had the cursor, and said only "That was
//     not the ID barcode" when staff scanned the wrong code (the small barcode, a loyalty QR, a gift card);
//   - the gift slip the POS prints had no barcode at all, so there was nothing to scan.
//
// PURE: imports only other pure readers. Tests: src/lib/scanText.test.js.

import { parseCustomerScan } from './customerScan.js';
import { looksLikeAamva } from './aamva.js';

const fmt16 = (s) => `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}`;
const URLISH = /[:/?=&.]/;

/**
 * The gift card code inside anything a scanner (or a person) can send, as 'XXXX-XXXX-XXXX-XXXX',
 * or null. Read: the code alone, with spaces or dashes, lower case, "gift:CODE", a web link with
 * ?code=CODE or the code as the last part of the address, and a code inside other text when it is
 * the only 16 character group there.
 */
export function giftCodeFromScan(raw) {
  let s = String(raw ?? '').trim();
  if (!s || s.length > 400) return null;
  s = s.replace(/^gift\s*[:;]\s*/i, '');
  const plain = s.replace(/[\s_-]/g, '').toUpperCase();
  if (/^[A-Z0-9]{16}$/.test(plain)) return fmt16(plain);

  // A web link: a code= style value first, then the last part of the address.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) || /^www\./i.test(s)) {
    const q = /[?&#](?:code|giftcode|gift_code|card|c|gc)=([^&#\s]+)/i.exec(s);
    if (q) { const v = decodeURIComponent(q[1]).replace(/[\s_-]/g, '').toUpperCase(); if (/^[A-Z0-9]{16}$/.test(v)) return fmt16(v); }
    const path = s.split(/[?#]/)[0].replace(/\/+$/, '').split('/').pop() || '';
    const p = path.replace(/[\s_-]/g, '').toUpperCase();
    if (/^[A-Z0-9]{16}$/.test(p)) return fmt16(p);
  }

  // Inside other text: exactly one group of 16, alone or as four groups of four.
  const up = s.toUpperCase();
  const hits = new Set();
  const re = /(?<![A-Z0-9])(?:[A-Z0-9]{16}|[A-Z0-9]{4}(?:[\s-][A-Z0-9]{4}){3})(?![A-Z0-9])/g;
  let m;
  while ((m = re.exec(up))) hits.add(m[0].replace(/[\s-]/g, ''));
  return hits.size === 1 ? fmt16([...hits][0]) : null;
}

/**
 * What a gift code box shows while text arrives, one key at a time. A web link or "gift:" text is
 * kept exactly as it comes until it is finished (Enter then reads the code out of it). Anything
 * else is upper case, and once it is a whole 16 character code it shows in groups of four.
 * Nothing is ever cut short: a scanner's text must arrive whole.
 * `group` false for a box that also takes promo codes: a promo code is matched exactly as written,
 * so it is never regrouped (WELCOMEBACK-7F3K9 has 16 letters and digits too).
 */
export function giftBoxValue(raw, { group = true } = {}) {
  const s = String(raw ?? '');
  if (URLISH.test(s)) return s.slice(0, 400);
  const up = s.toUpperCase().replace(/[^A-Z0-9\s-]/g, '').slice(0, 60);
  const clean = up.replace(/[^A-Z0-9]/g, '');
  return group && clean.length === 16 ? fmt16(clean) : up;
}

/**
 * The words for staff when the ID check is sent something that is not the ID's barcode.
 * null when the text IS an ID barcode (aamva.js reads it).
 */
export function idScanProblem(raw) {
  const t = String(raw ?? '');
  if (looksLikeAamva(t)) return null;
  const s = t.trim();
  const back = 'Scan the large flat barcode on the back of the ID.';
  if (parseCustomerScan(s)) return `That was a customer's loyalty code. ${back}`;
  if (giftCodeFromScan(s)) return `That was a gift card. ${back}`;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) return `That was a web link QR code. ${back}`;
  if (/^[0-9A-Z-]{4,24}$/i.test(s)) return `That was the small barcode. ${back}`;
  return `That was not the ID barcode. ${back}`;
}

/**
 * The character a key press adds to a scan, or null when the key adds nothing (Shift, arrows,
 * shortcuts). Enter and Tab are line breaks: an ID barcode has several lines, and a scanner may end
 * each with either.
 */
export function scanKeyChar(e) {
  if (!e || e.ctrlKey || e.metaKey || e.altKey) return null;
  if (e.key === 'Enter' || e.key === 'Tab') return '\n';
  if (typeof e.key === 'string' && e.key.length === 1) return e.key;
  return null;
}
