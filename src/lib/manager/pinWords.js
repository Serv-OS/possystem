// src/lib/manager/pinWords.js
//
// 5.12.311: "PIN not recognised" is the security check's one answer, the same for every venue. Only the
// words shown change: a US venue reads "recognized". The Manager app tells it the venue each time a
// snapshot lands (held in memory, for this tab only); before that, the venue this device last worked on.
import { getActiveCurrencyCode } from '../currency.js';
import { venueWordsIn } from '../../../supabase/functions/_shared/venueWords.js';

let shownVenue = null;
/** The currency of the venue whose app is open. */
export function rememberVenue(currency) { if (currency) shownVenue = String(currency); }
/** A server's answer as this venue reads it. Anything without the word comes back as it was. */
export const pinWords = (text) => venueWordsIn(text, ['recognised'], shownVenue || getActiveCurrencyCode());
