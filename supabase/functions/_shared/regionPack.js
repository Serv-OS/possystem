// supabase/functions/_shared/regionPack.js
//
// THE REGION PACK (v5.11.101). One source of truth for what changes when a venue is in the US
// rather than the UK: the money symbol, how dates read, the phone country code, which payroll
// fields a staff record carries, which documents a person needs to work, which pay periods are
// allowed, how holiday works and what the payroll export holds.
//
// It FOLLOWS THE VENUE, as the currency does (Peter, 24 Oct 2026: "we can have a US site and the
// currency changes, and local features should turn on the same way"). There is no switch for it:
// a venue whose currency is USD is a US venue, GBP is the UK, EUR is Ireland. A country column, if
// one is ever added to locations, wins over the currency (regionOf reads it first).
//
// PURE: no imports, so the Back Office, the staff app (through staff-portal), the edge functions
// and node:test all read the same rules (src/lib/regionPack.js re exports it with the browser's
// active venue; src/lib/regionPack.test.js tests every case).
//
// UK FIGURES NEVER MOVE: the UK pack is exactly what the app did before this file existed
// (12.07% holiday, BACS export with sort code and account number, NI number, Right to Work).

/** @typedef {'UK'|'US'|'IE'} Country */

// 5.12.91 (HR feedback batch 2, 24 Nov 2026): Share Code, Home Office / Visa check and Term dates are
// their own UK document types (someone on a student visa needs all three kept up to date). They
// were all being filed under Right to Work, so nobody could tell which paper was held or expiring.
// 5.12.219 (HR feedback, 5 Dec 2026): Previous employment contract and P45 from the previous employer, for
// people who came over under TUPE or when a business keeps earlier employment records. Both hold pay
// and the NI number, so they are stored as identity papers (private, same rule as Right to Work).
const UK_DOCS = ['RTW', 'shareCode', 'visaCheck', 'termDates', 'prevContract', 'p45', 'foodHygieneL2', 'allergenTraining', 'SIA', 'firstAid', 'other'];
// 5.12.351: the alcohol server permit (Utah: alcohol server training for anyone who serves or sells alcohol).
const US_DOCS = ['I9', 'W4', 'foodHandler', 'alcoholPermit', 'allergenTraining', 'firstAid', 'other'];
const IE_DOCS = ['RTW', 'prevContract', 'foodHygieneL2', 'allergenTraining', 'firstAid', 'other'];

/** Every document type any region uses, with its label and its group (compliance or training). */
export const DOC_INFO = {
  RTW: { label: 'Right to Work', group: 'compliance' },
  // file: the stored file's name prefix. Identity papers open only for owners, admins and logins with
  // Can see payroll details, and that rule reads the file NAME (20261121a: RTW-, I9-, passport-,
  // visa-, id-; 20270213a adds W4-). A share code and a visa check are identity papers, so they are stored under a
  // prefix the rule already knows. No database change is needed for the new types.
  shareCode: { label: 'Share Code', group: 'compliance', file: 'id' },
  visaCheck: { label: 'Home Office / Visa check', group: 'compliance', file: 'visa' },
  termDates: { label: 'Term dates', group: 'compliance' },
  prevContract: { label: 'Previous employment contract', group: 'compliance', file: 'id' },
  p45: { label: 'P45 from previous employer', group: 'compliance', file: 'id' },
  SIA: { label: 'SIA Licence', group: 'compliance' },
  I9: { label: 'Form I-9 (work eligibility)', group: 'compliance' },
  W4: { label: 'Form W-4 (tax withholding)', group: 'compliance' },
  foodHygieneL2: { label: 'Food Hygiene L2', group: 'training' },
  foodHandler: { label: 'Food handler permit', group: 'training' },
  alcoholPermit: { label: 'Alcohol server permit', group: 'training' },
  allergenTraining: { label: 'Allergen Training', group: 'training' },
  firstAid: { label: 'First Aid', group: 'training' },
  other: { label: 'Other', group: 'other' },
  // 5.12.350: kept by ServOS when someone accepts an offer or signs a contract (workforce-onboarding).
  // Every region; never picked by hand, so they are in no region's documentTypes.
  signedOffer: { label: 'Signed offer letter', group: 'signed' },
  signedContract: { label: 'Signed contract', group: 'signed' },
};

const PACKS = {
  UK: {
    country: 'UK', countryName: 'United Kingdom', currency: 'GBP', currencySymbol: '£', locale: 'en-GB',
    dateFormat: 'DD/MM/YYYY',
    phoneDefaultCountryCode: '44', phoneFormat: '07700 900123',
    // The fields a staff record carries for payroll. bank: sort code + account number (BACS).
    payrollFields: ['bankSortCode', 'bankAccount', 'bankAccountName', 'niNumber', 'taxCode'],
    bankDetails: true,
    documentTypes: UK_DOCS,
    requiredDocs: ['RTW'],             // SIA joins when the position needs it (WfCompliance)
    workDocLabel: 'Right to Work',
    payPeriods: ['weekly', 'fortnightly', 'fourweekly', 'monthly'],
    holidayRules: 'uk',                // 12.07% accrual on hours for hourly staff
    overtimeWeeklyHours: null,         // UK has no statutory overtime premium
    payrollExport: 'bacs',
  },
  US: {
    country: 'US', countryName: 'United States', currency: 'USD', currencySymbol: '$', locale: 'en-US',
    dateFormat: 'MM/DD/YYYY',
    phoneDefaultCountryCode: '1', phoneFormat: '(801) 555-1234',
    // No bank fields: a US venue pays through its payroll provider, which holds them. SSN last 4
    // only (never the whole number), and the provider's own employee id for the export.
    payrollFields: ['ssnLast4', 'payrollEmployeeId'],
    bankDetails: false,
    documentTypes: US_DOCS,
    requiredDocs: ['I9', 'W4'],
    workDocLabel: 'Form I-9',
    payPeriods: ['weekly', 'fortnightly', 'semimonthly', 'monthly'],
    holidayRules: 'us',                // no statutory accrual: off for now
    overtimeWeeklyHours: 40,           // federal FLSA: over 40 hours in a work week is overtime
    payrollExport: 'us_payroll',
  },
  IE: {
    country: 'IE', countryName: 'Ireland', currency: 'EUR', currencySymbol: '€', locale: 'en-IE',
    dateFormat: 'DD/MM/YYYY',
    phoneDefaultCountryCode: '353', phoneFormat: '085 123 4567',
    payrollFields: ['bankAccount', 'bankAccountName'],
    bankDetails: true,
    documentTypes: IE_DOCS,
    requiredDocs: ['RTW'],
    workDocLabel: 'Right to Work',
    payPeriods: ['weekly', 'fortnightly', 'fourweekly', 'monthly'],
    holidayRules: 'uk',
    overtimeWeeklyHours: null,
    payrollExport: 'bacs',
  },
};

const COUNTRY_ALIASES = { GB: 'UK', UK: 'UK', 'UNITED KINGDOM': 'UK', US: 'US', USA: 'US', 'UNITED STATES': 'US', IE: 'IE', IRL: 'IE', IRELAND: 'IE' };
const BY_CURRENCY = { GBP: 'UK', USD: 'US', EUR: 'IE' };

/**
 * The venue's country. A country field wins when there is one; else the currency (USD is the US,
 * GBP the UK, EUR Ireland); else the UK, which is what every screen assumed before.
 * @param {{country?:string, currency?:string}|string|null|undefined} venue  a row, or a currency code
 * @returns {Country}
 */
export function regionOf(venue) {
  const v = typeof venue === 'string' ? { currency: venue } : (venue || {});
  const c = COUNTRY_ALIASES[String(v.country || '').trim().toUpperCase()];
  if (c) return c;
  return BY_CURRENCY[String(v.currency || '').trim().toUpperCase()] || 'UK';
}

/** The whole pack for a venue (a row with country/currency, or a currency code). A fresh copy. */
export function regionPack(venue) {
  const p = PACKS[regionOf(venue)];
  return { ...p, payrollFields: [...p.payrollFields], documentTypes: [...p.documentTypes], requiredDocs: [...p.requiredDocs], payPeriods: [...p.payPeriods] };
}

/** Is this pay period type allowed for the venue? */
export function payPeriodAllowed(venue, type) {
  return PACKS[regionOf(venue)].payPeriods.includes(String(type || ''));
}

/** The stored file's name prefix for a document type: the type itself, unless DOC_INFO gives one
 *  (so identity papers keep their private rule). Letters and digits only. */
export function docFilePrefix(type) {
  const safe = String(DOC_INFO[type]?.file || type || 'doc').replace(/[^a-z0-9]/gi, '');
  return safe || 'doc';
}

/** A document type's label ('I9' reads "Form I-9 (work eligibility)"). Unknown types read as given. */
export function docLabel(type) {
  return DOC_INFO[type]?.label || String(type || '');
}

/**
 * A phone number in E.164 ('+18015551234'), read with the venue's country, or null.
 *   already +E.164           passes through (any country)
 *   00 then the country      '+' and the rest (0044 7700..., 001 801...)
 *   UK venue (44)            07700 900123 -> +447700900123; 447700900123 -> +447700900123
 *   US venue (1)             801 555 1234 / (801) 555-1234 / 801-555-1234 -> +18015551234;
 *                            1 801 555 1234 -> +18015551234
 *   Ireland (353)            085 123 4567 -> +353851234567
 * The old reader was UK only: a US local 801 555 1234 became +44801..., a number nobody has.
 * @param {string} raw
 * @param {string|object} [countryCodeOrVenue='44']  '44' | '1' | '353', or a venue row / currency
 */
export function toE164(raw, countryCodeOrVenue = '44') {
  if (raw == null || raw === '') return null;
  const cc = typeof countryCodeOrVenue === 'string' && /^\d{1,3}$/.test(countryCodeOrVenue)
    ? countryCodeOrVenue
    : PACKS[regionOf(countryCodeOrVenue)].phoneDefaultCountryCode;
  let s = String(raw).trim().replace(/[\s()\-.]/g, '');
  const valid = (x) => (/^\+[1-9]\d{6,14}$/.test(x) ? x : null);
  if (s.startsWith('+')) return valid(s);
  if (!/^\d+$/.test(s)) return null;
  if (s.startsWith('00')) return valid('+' + s.slice(2));
  if (cc === '1') {
    // North American numbers: ten digits (area code first, never 0 or 1), or eleven with the 1.
    // 5.12.212: the exchange (digits 4 to 6) never starts 0 or 1 either.
    if (/^[2-9]\d{2}[2-9]\d{6}$/.test(s)) return '+1' + s;
    if (/^1[2-9]\d{2}[2-9]\d{6}$/.test(s)) return '+' + s;
    return null;
  }
  if (s.startsWith('0')) return valid('+' + cc + s.slice(1));          // national 0 dropped
  if (s.startsWith(cc)) return valid('+' + s);                         // country code without the +
  if (/^[1-9]\d{6,14}$/.test(s)) return valid('+' + cc + s);           // bare national, no leading 0
  return null;
}

/**
 * 5.12.212: a phone number the way people write it in the venue's country, for showing on screen.
 *   US venue   +18015551234 / 8015551234 / 1-801-555-1234  -> (801) 555-1234
 *   UK venue   +447700900123 / 07700900123                 -> 07700 900123
 *   a number from another country (a +44 at a US venue)    -> +44 7700 900123
 * Anything that is not a phone number is shown as it was typed (never hidden, never ''), and an
 * empty value reads ''.
 */
export function formatPhone(raw, venue = 'GBP') {
  if (raw == null) return '';
  const typed = String(raw).trim();
  if (!typed) return '';
  const e = toE164(typed, venue);
  if (!e) return typed;
  const home = PACKS[regionOf(venue)].phoneDefaultCountryCode;
  if (e.startsWith('+1') && e.length === 12) {
    const d = e.slice(2);
    const local = `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
    return home === '1' ? local : `+1 ${local}`;
  }
  if (e.startsWith('+44')) {
    const n = e.slice(3);
    if (home === '44') return n.startsWith('7') ? `0${n.slice(0, 4)} ${n.slice(4)}` : `0${n}`;
    return n.startsWith('7') ? `+44 ${n.slice(0, 4)} ${n.slice(4)}` : `+44 ${n}`;
  }
  if (e.startsWith('+353') && home === '353') return `0${e.slice(4)}`;
  return e;
}

/**
 * 5.12.212 (Peter, 3 Dec 2026: "US accounts use a US phone number", "make sure texts come from a
 * US number too", "only for US accounts"): which of our numbers a text goes out from.
 *   a US venue           the US number (env TWILIO_FROM_NUMBER_US), when it is set
 *   every other venue    the UK number (env TWILIO_FROM_NUMBER), exactly as before
 *   venue not known      by the number being texted: a +1 number gets the US number, else the UK one
 * Pure: the caller passes the two numbers in, so tests run without Deno.
 * @param {{venue?: object|string|null, to?: string, ukFrom?: string, usFrom?: string}} o
 * @returns {string} the From number ('' when none is set)
 */
export function smsFromFor({ venue = null, to = '', ukFrom = '', usFrom = '' } = {}) {
  const known = venue && (typeof venue === 'string' ? venue.trim() : (venue.country || venue.currency));
  const us = known ? regionOf(venue) === 'US' : String(to || '').startsWith('+1');
  return (us && usFrom) ? usFrom : (ukFrom || '');
}

/**
 * 5.12.262: a US venue's text always ends with how to opt out (US carrier rule for a registered
 * campaign; the words match src/lib/smsConsent.js). A text that already says STOP is left alone,
 * and so is every text from a venue outside the US.
 * @param {string} message
 * @param {object|string|null} venue a venue row or a currency code
 */
export const SMS_STOP_WORDS = 'Reply STOP to opt out.';
export function withStopWords(message, venue) {
  const text = String(message ?? '');
  const known = venue && (typeof venue === 'string' ? venue.trim() : (venue.country || venue.currency));
  if (!text.trim() || !known || regionOf(venue) !== 'US') return text;
  // 1 Jan 2027: only real opt out words count ("Reply STOP", "Text stop to end"). A venue
  // called "Pit Stop Diner", or a link with pit-stop in it, still gets the line.
  if (/\b(reply|text|txt|send)\s+["']?stop\b|\bstop["']?\s+to\b/i.test(text)) return text;
  return `${text.replace(/\s+$/, '')} ${SMS_STOP_WORDS}`;
}

/**
 * A date the venue's way: 'DD/MM/YYYY' (UK, Ireland) or 'MM/DD/YYYY' (US), from 'YYYY-MM-DD'.
 * Anything that is not a date reads as an empty string.
 */
export function fmtDateNumeric(iso, venue) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return '';
  return PACKS[regionOf(venue)].dateFormat === 'MM/DD/YYYY' ? `${m[2]}/${m[3]}/${m[1]}` : `${m[3]}/${m[2]}/${m[1]}`;
}

/**
 * A money amount the Workforce way: symbol + grouped figure ("£1,234", "$1,234.50"). With a GBP
 * venue this is exactly the string the Workforce screens built before (en-GB grouping, the same
 * decimals), so UK figures read byte for byte as they did.
 */
export function wfMoneyText(n, dp = 0, venue = 'GBP') {
  const p = PACKS[regionOf(venue)];
  return p.currencySymbol + Number(n || 0).toLocaleString(p.locale, { minimumFractionDigits: dp, maximumFractionDigits: dp });
}
