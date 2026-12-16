// src/lib/aamva.js
//
// 5.12.197 (Peter, 2 Dec 2026): read a US or Canadian driver's licence or state ID from the 2D
// scanner. The PDF417 barcode on the back follows the AAMVA standard and carries the date of birth,
// expiry, name and licence number as plain text. A handheld or built in 2D scanner types that text
// like a keyboard: this reads it. Pure, tested (aamva.test.js).
//
// The scanner may send the line breaks as Enter, as nothing at all, or as the record separator, so
// the fields are found by their three letter codes wherever they sit.

import { activeText } from './venueWords.js';   // 5.12.313: UK and US words

const CODES = ['DAQ', 'DCS', 'DAC', 'DCT', 'DAD', 'DBB', 'DBA', 'DBD', 'DAJ', 'DAK', 'DAG', 'DAI', 'DCF', 'DCG', 'DBC', 'DAU', 'DAY', 'DCA', 'DCB', 'DCD', 'DDE', 'DDF', 'DDG', 'DAB', 'DAA', 'DDA', 'DDB', 'DDD', 'DAW', 'DAZ', 'DCU'];
const CODE_RE = new RegExp(`(${CODES.join('|')})`, 'g');

/** True when the text looks like an AAMVA licence barcode (the "ANSI " header or its fields). */
export function looksLikeAamva(text) {
  const t = String(text || '');
  return /ANSI\s*\d{6}/.test(t) || (/DAQ/.test(t) && /DBB/.test(t));
}

// A date as the card writes it: MMDDCCYY (US) or CCYYMMDD (Canada). Returns 'YYYY-MM-DD' or null.
function cardDate(raw) {
  const d = String(raw || '').replace(/\D/g, '').slice(0, 8);
  if (d.length !== 8) return null;
  const okDate = (y, m, day) => {
    const Y = Number(y), M = Number(m), D = Number(day);
    if (!(Y > 1900 && Y < 2200 && M >= 1 && M <= 12 && D >= 1 && D <= 31)) return null;
    const dt = new Date(Date.UTC(Y, M - 1, D));
    return dt.getUTCMonth() === M - 1 ? `${y}-${m}-${day}` : null;
  };
  return okDate(d.slice(4, 8), d.slice(0, 2), d.slice(2, 4)) || okDate(d.slice(0, 4), d.slice(4, 6), d.slice(6, 8));
}

// eslint-disable-next-line no-control-regex
const clean = (v) => String(v || '').replace(/[\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim();
const title = (v) => clean(v).toLowerCase().replace(/(^|[\s'-])([a-z])/g, (m, a, b) => a + b.toUpperCase());

/**
 * The fields of a scanned licence.
 * Returns { ok, firstName, lastName, dob, expiry, state, licence } (dates 'YYYY-MM-DD'), or
 * { ok: false, why } when the text is not a licence or has no date of birth.
 */
export function parseAamva(text) {
  const raw = String(text || '');
  if (!looksLikeAamva(raw)) return { ok: false, why: activeText('This is not a driver\'s [[licence]] or ID barcode. Scan the barcode on the back of the card.') };
  // Every field starts with its code: cut the text at each code and keep the first value of each.
  const f = {};
  const parts = raw.split(CODE_RE);
  for (let i = 1; i < parts.length; i += 2) {
    const code = parts[i];
    if (f[code] !== undefined) continue;
    // A value runs to the next line break or record separator; "DL"/"ID" subfile markers glued to
    // the end of the header are not part of a value.
    // eslint-disable-next-line no-control-regex
    f[code] = clean(String(parts[i + 1] || '').split(/[\n\r\x1e]/)[0]);
  }
  const dob = cardDate(f.DBB);
  if (!dob) return { ok: false, why: 'The date of birth could not be read. Scan again, or type it in.' };
  let first = f.DAC || '';
  let last = f.DCS || '';
  // Old cards (AAMVA 1): DCT holds the given names, DAA the whole name "LAST,FIRST,MIDDLE".
  if (!first && f.DCT) first = f.DCT.split(/[ ,]/)[0];
  if ((!first || !last) && f.DAA) {
    const [l, fi] = f.DAA.split(/,|\$/);
    last = last || l || '';
    first = first || fi || '';
  }
  return {
    ok: true,
    firstName: title(first),
    lastName: title(last),
    dob,
    expiry: cardDate(f.DBA),
    state: clean(f.DAJ).slice(0, 2).toUpperCase() || null,
    licence: clean(f.DAQ) || null,
  };
}

/** Whole years between a 'YYYY-MM-DD' date of birth and today ('YYYY-MM-DD', the venue's date). */
export function ageOn(dob, today) {
  const [y, m, d] = String(dob || '').split('-').map(Number);
  const [ty, tm, td] = String(today || '').split('-').map(Number);
  if (!y || !ty) return null;
  let age = ty - y;
  if (tm < m || (tm === m && td < d)) age -= 1;
  return age;
}

/**
 * The verdict for a scanned card.
 *   card       parseAamva(...) result
 *   today      the venue's date, 'YYYY-MM-DD'
 *   legalAge   21 in the US, 18 in the UK
 * Returns { pass, result: 'passed' | 'under_age' | 'expired', age, words }.
 */
export function idVerdict(card, today, legalAge) {
  const age = ageOn(card?.dob, today);
  if (age === null) return { pass: false, result: 'unreadable', age: null, words: 'The date of birth could not be read.' };
  if (age < legalAge) return { pass: false, result: 'under_age', age, words: `Under ${legalAge}: ${age} years old. Do not serve alcohol.` };
  if (card.expiry && card.expiry < today) return { pass: false, result: 'expired', age, words: 'This ID has expired. Ask for a valid ID.' };
  return { pass: true, result: 'passed', age, words: `${age} years old. OK to serve.` };
}

/** 5.12.199: a typed day, month and year as 'YYYY-MM-DD', or null when it is not a real date. */
export function partsToYmd(y, m, d) {
  const Y = Number(y), M = Number(m), D = Number(d);
  if (String(y).length !== 4 || !(Y > 1900 && Y < 2200 && M >= 1 && M <= 12 && D >= 1 && D <= 31)) return null;
  const dt = new Date(Date.UTC(Y, M - 1, D));
  if (dt.getUTCMonth() !== M - 1) return null;
  return `${Y}-${String(M).padStart(2, '0')}-${String(D).padStart(2, '0')}`;
}

/** 5.12.201: a 'YYYY-MM-DD' date the venue's way: 06/30/1990 (US) or 30/06/1990 (UK). '' for none. */
export function ymdText(ymd, us) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
  if (!m) return '';
  return us ? `${m[2]}/${m[3]}/${m[1]}` : `${m[3]}/${m[2]}/${m[1]}`;
}
