// src/lib/venueWords.js
//
// 5.12.310: the UK and US words in the browser. The list and the rules live in
// supabase/functions/_shared/venueWords.js (one copy for the app and the edge functions); this file
// adds the venue the screen is on, read from the active currency, as lib/regionPack.js does. Where a
// screen holds its own venue row, pass that instead (venueText, venueWord).

import { getActiveCurrencyCode } from './currency.js';
import { orderTypeText, ticketLabel, venueText, venueWord, venueWordsIn, usWords } from '../../supabase/functions/_shared/venueWords.js';

export { venueText, venueWord, venueWordsIn, usWords, aOrAn, orderTypeText, receiptOrderType, ticketLabel, UK_WORDS, WORD_PAIRS } from '../../supabase/functions/_shared/venueWords.js';

/** One word for the venue this screen is on. */
export const activeWord = (uk) => venueWord(uk, getActiveCurrencyCode());

/** A line with its changing words marked [[like this]], for the venue this screen is on. */
export const activeText = (text) => venueText(text, getActiveCurrencyCode());

/** A line written in UK words somewhere else (a server's answer, a shared list), with only these words changed. */
export const activeWordsIn = (text, words) => venueWordsIn(text, words, getActiveCurrencyCode());

/** Is the venue this screen is on in the US? */
export const activeUsWords = () => usWords(getActiveCurrencyCode());

/** An order type drawn from its stored key, for the venue this screen is on (5.12.313). */
export const activeOrderType = (type) => orderTypeText(type, getActiveCurrencyCode());

/** A walk in label the POS stamped ("Takeaway . Sam"), as it is drawn at this venue. */
export const activeTicketLabel = (label) => ticketLabel(label, getActiveCurrencyCode());
