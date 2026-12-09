// 5.12.262 (Peter, 9 Dec 2026: "we need the US number setting up and testing"). US carriers only
// deliver texts from a registered campaign, and the registration quotes the words a guest sees
// when they give their number. These are those words, in ONE place, so every guest screen says
// exactly what the Twilio campaign says. US venues only: every other venue's screens are unchanged.
//
// If these words change, the campaign's "How do end-users consent" answer must change with them.
export const SMS_PRIVACY_URL = 'https://www.serv-os.app/legal/privacy';
export const SMS_TERMS_URL = 'https://www.serv-os.app/legal/terms';

/** True for a venue in the US (its currency is USD). Takes a currency code or a location row. */
export function isUsSmsVenue(venue) {
  const cur = typeof venue === 'string' ? venue : venue?.currency;
  return String(cur || '').toUpperCase() === 'USD';
}

/** What the texts are about on this screen. */
const ABOUT = { order: 'this order', booking: 'this booking', waitlist: 'your table' };

/** The consent sentence, without the Privacy and Terms links that follow it. */
export function smsConsentWords(venueName, about = 'order') {
  const who = String(venueName || '').trim() || 'this venue';
  return `By giving your number you agree to get texts from ${who} about ${ABOUT[about] || ABOUT.order}, sent by ServOS. Message frequency varies. Msg & data rates may apply. Reply STOP to opt out, HELP for help.`;
}

/** The words added to the end of a US venue's text so the guest can always opt out. */
export const SMS_STOP_WORDS = 'Reply STOP to opt out.';
