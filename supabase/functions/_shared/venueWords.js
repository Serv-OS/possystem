// supabase/functions/_shared/venueWords.js
//
// UK AND US WORDS (5.12.310; Peter, 14 Dec 2026: "in the UK we say rota, the US says schedule";
// 16 Dec 2026: "yes to the words"). THE ONE LIST of words that differ by country, for the app and the
// edge functions. A US venue reads the US word. Every other venue, and a screen where no venue is
// known, reads exactly the words that were typed, letter for letter. There is no switch: it follows the
// venue's country, as the currency, the dates and the phone numbers do (regionPack.regionOf).
//
// HOW TO USE IT. Write the line in UK words and put [[ ]] round each word that changes:
//     venueText('Order for [[collection]]', venue)   UK 'Order for collection'  US 'Order for pickup'
//     venueWord('Collection', venue)                 UK 'Collection'            US 'Pickup'
// Only a marked word moves. Nothing here searches a sentence: "collection" is also a gift Collection
// category, "bill" is also a supplier's bill, and a venue's own typed words are never touched.
// WORDS ON SCREEN ONLY: never pass an order type key, a saved value, a column or an address through it.
//
// Tax words (VAT, Sales tax) live in taxWords.js: whether tax is in the price changes the sentence.
// Phone numbers, dates and money live in regionPack.js.
//
// PURE: imports only regionPack.js (which imports nothing); node --test and the edge functions load it.

import { regionOf } from './regionPack.js';

/**
 * Every agreed pair, in lower case: [UK, US] or [UK, US, UK plural, US plural]. Capitals follow the word
 * that was marked. A word whose US form depends on the line has its own entry ('bill' is the guest's bill;
 * a supplier's bill is never marked).
 */
export const WORD_PAIRS = Object.freeze([
  // Staff
  ['rota', 'schedule', 'rotas', 'schedules'],
  ['roster', 'schedule', 'rosters', 'schedules'],
  ['rostered', 'scheduled'],
  ['holiday', 'time off', 'holidays', 'time off'],
  ['annual leave', 'paid time off (PTO)'],
  ['bank holiday', 'public holiday', 'bank holidays', 'public holidays'],
  ['new starter', 'new hire', 'new starters', 'new hires'],
  ['tronc', 'tip pool', 'troncs', 'tip pools'],
  ['sort code', 'routing number', 'sort codes', 'routing numbers'],
  ['surname', 'last name', 'surnames', 'last names'],
  ['fortnightly', 'every two weeks'],
  // Time off, people who have left and contracts. Our pick of 16 Dec 2026, not yet Peter's: this block
  // and the words marked with it are one commit, so any of them can be taken out.
  ['leave request', 'time off request', 'leave requests', 'time off requests'],
  ['request leave', 'request time off'],
  ['approved leave', 'approved time off'],
  ['unpaid leave', 'unpaid time off'],
  ['leaver', 'former employee', 'leavers', 'former employees'],
  ['zero hours', 'variable hours'],
  // Places
  ['postcode', 'ZIP code', 'postcodes', 'ZIP codes'],
  ['county', 'state', 'counties', 'states'],
  // Orders
  ['takeaway', 'to go', 'takeaways', 'to go orders'],
  ['take away', 'to go'],
  ['eat in', 'dine in'],
  ['collection', 'pickup', 'collections', 'pickups'],
  ['collect', 'pick up'],
  ['collected', 'picked up'],
  ['collects', 'picks up'],
  ['collecting', 'picking up'],
  ['counter collect', 'counter pickup'],
  ['bill', 'check', 'bills', 'checks'],
  ['basket', 'cart', 'baskets', 'carts'],   // Peter, 16 Dec 2026
  ['starter', 'appetizer', 'starters', 'appetizers'],
  ['main', 'entree', 'mains', 'entrees'],
  ['pudding', 'dessert', 'puddings', 'desserts'],
  ['wastage', 'waste'],
  ['pence', 'cents'],
  ['pound', 'dollar', 'pounds', 'dollars'],
  // Spelling
  ['cancelled', 'canceled'],
  ['cancelling', 'canceling'],
  ['colour', 'color', 'colours', 'colors'],
  ['coloured', 'colored'],
  ['organisation', 'organization', 'organisations', 'organizations'],
  ['labour', 'labor'],
  ['centre', 'center', 'centres', 'centers'],
  ['centred', 'centered'],
  ['metre', 'meter', 'metres', 'meters'],
  ['grey', 'gray', 'greys', 'grays'],
  ['licence', 'license', 'licences', 'licenses'],
  ['programme', 'program', 'programmes', 'programs'],
  ['catalogue', 'catalog', 'catalogues', 'catalogs'],
  ['enquiry', 'inquiry', 'enquiries', 'inquiries'],
  // 5.12.314: spellings the first list missed
  ['flavour', 'flavor', 'flavours', 'flavors'],
  ['behaviour', 'behavior', 'behaviours', 'behaviors'],
  ['honour', 'honor', 'honours', 'honors'],
  ['honoured', 'honored'],
  ['fibre', 'fiber', 'fibres', 'fibers'],
  ['fulfil', 'fulfill', 'fulfils', 'fulfills'],
  ['fulfilment', 'fulfillment', 'fulfilments', 'fulfillments'],
  ['enrol', 'enroll', 'enrols', 'enrolls'],
  ['enrolment', 'enrollment', 'enrolments', 'enrollments'],
  ['acknowledgement', 'acknowledgment', 'acknowledgements', 'acknowledgments'],
  ['unrecognised', 'unrecognized'],
  ['unauthorised', 'unauthorized'],
  ['optimiser', 'optimizer'],
  ['maths', 'math'],
  ['autumn', 'fall'],
].map(Object.freeze));

/** Verbs spelled with an s in the UK and a z in the US: authorise, authorised, authorising, authorisation... */
export const ISE_STEMS = Object.freeze(['authoris', 'customis', 'optimis', 'summaris', 'categoris', 'recognis', 'personalis',
  'organis', 'finalis', 'prioritis', 'standardis', 'emphasis', 'apologis', 'specialis', 'minimis', 'maximis',
  'utilis', 'subsidis']);
const ISE_ENDS = ['e', 'ed', 'es', 'ing', 'ation', 'ations'];

const US = new Map();
for (const [uk, us, ukMany, usMany] of WORD_PAIRS) {
  US.set(uk, us);
  if (ukMany) US.set(ukMany, usMany);
}
for (const stem of ISE_STEMS) {
  for (const end of ISE_ENDS) {
    const uk = stem + end;
    US.set(uk, `${stem.slice(0, -1)}z${end}`);
  }
}

/** Every UK word the list knows, lower case: what the release check looks for. */
export const UK_WORDS = Object.freeze([...US.keys()]);

// The US word with the capitals of the UK word that was typed: COLLECTION, Collection, collection.
function likeTyped(typed, us) {
  if (typed === typed.toUpperCase() && typed !== typed.toLowerCase()) return us.toUpperCase();
  if (typed[0] !== typed[0].toLowerCase()) return us[0].toUpperCase() + us.slice(1);
  return us;
}

/** Is this venue (a row with country or currency, or a currency code) in the US? Unknown is not. */
export const usWords = (venue) => regionOf(venue) === 'US';

/** One word or phrase from the list, for this venue. A word the list does not know comes back as typed. */
export function venueWord(uk, venue) {
  const typed = String(uk ?? '');
  if (!typed || !usWords(venue)) return typed;
  const lead = /^(pre|re|non)-/i.exec(typed)?.[0] || '';   // pre-authorised, re-authorises, non-cancelled
  const us = US.get(typed.slice(lead.length).toLowerCase());
  return us ? lead + likeTyped(typed.slice(lead.length), us) : typed;
}

/**
 * A line that is already written in UK words somewhere else (a default message, a server's reply), with
 * only the words named in `words` changed for this venue. For lines that cannot carry the [[ ]] marks.
 */
export function venueWordsIn(text, words, venue) {
  if (typeof text !== 'string' || !usWords(venue)) return text;
  return (words || []).reduce((line, w) => line.replace(new RegExp(`(^|[^A-Za-z{_])(${w})(?![A-Za-z}_])`, 'gi'), (_, before, typed) => before + venueWord(typed, venue)), text);
}

/** 'an appetizer' where a US word starts with a vowel; every other venue keeps the 'a' the line always had. */
export function aOrAn(next, venue) {
  return usWords(venue) && /^[aeiou]/i.test(String(next || '')) ? 'an' : 'a';
}

/**
 * The order type a receipt prints when there is no table. A venue outside the US prints exactly what it
 * did (the stored key, 'Drive thru' for drive-thru); a US venue's guest reads Pickup, To go, Dine in.
 */
const US_RECEIPT_TYPE = { collection: 'Pickup', takeaway: 'To go', 'dine-in': 'Dine in', delivery: 'Delivery', counter: 'Counter' };
export function receiptOrderType(type, venue) {
  if (type === 'drive-thru') return 'Drive thru';
  return (usWords(venue) && US_RECEIPT_TYPE[String(type ?? '').toLowerCase()]) || type;
}

/**
 * 5.12.313: an order type that a screen draws straight from its stored key. Outside the US it is drawn
 * exactly as it is stored ('takeaway', 'drive-thru'); a US venue reads To go, Pickup, Dine in, Drive thru.
 */
export const orderTypeText = (type, venue) => (usWords(venue) ? receiptOrderType(type, venue) : type);

/**
 * 5.12.313: the label a POS stamps on a walk in order ("Takeaway . Sam", "collection") as it is drawn or
 * printed. The stored label never changes: the kitchen screens and the void match on it. Only an order
 * type at the very front moves, so a customer or a table called Collection Jones is left alone.
 */
export function ticketLabel(label, venue) {
  if (typeof label !== 'string' || !usWords(venue)) return label;
  return label.replace(/^(takeaway|collection|dine-in|eat in|drive-thru)(?=$| \u00b7 )/i, (t) => receiptOrderType(t.replace(/^eat in$/i, 'dine-in'), venue));
}

/** A line in UK words with the words that change marked [[like this]], for this venue. */
export function venueText(text, venue) {
  if (typeof text !== 'string') return text;
  return text.replace(/\[\[([^[\]]+)\]\]/g, (_, w) => venueWord(w, venue));
}

