// What may go out from the US number (Peter, 16 Dec 2026).
//
// US carriers deliver a text only from a campaign they approved, for what that campaign says. Ours (Twilio
// A2P) is one number and one campaign, for two kinds of text:
//   (a) order texts to a guest who ordered on a restaurant's online ordering page and typed their number there;
//   (b) work texts to a member of staff who checked the box in the ServOS Staff app (staffTexts.js).
// Nothing else. Loyalty welcome, marketing, bookings, the waitlist, reviews, alerts, PIN texts, and orders
// taken at the POS, kiosk or a table would break it and could get the number shut off.
//
// Every place that sends asks usTextAllowed first. A text from the UK number is never touched.

import { isStaffText } from './staffTexts.js';

/**
 * THE SWITCH for (b), staff texts. OFF: the campaign in review covers order texts only.
 * Turn it on (true) when the UPDATED campaign, the one that also lists staff texts, is approved. Then deploy
 * send-sms, staff-portal, manager-approve and team-chat, and release the app (it reads this file too). While
 * it is off the box in the staff app still saves who said yes, and every staff text is refused in words.
 */
export const US_STAFF_TEXTS_ON = false;

export const US_TEXT_WORDS = US_STAFF_TEXTS_ON
  ? 'Not sent: texts at US venues are only for online orders, and for staff who turned them on.'
  : 'Not sent: texts at US venues are only for online orders for now.';
export const US_TEXT_CODE = 'us_online_orders_only';
export const STAFF_NOT_ON_WORDS = 'Not sent: they have not turned on texts in the staff app.';
export const STAFF_NOT_ON_CODE = 'staff_texts_not_on';
export const STAFF_STOPPED_WORDS = 'Not sent: they replied STOP to our texts.';
export const STAFF_STOPPED_CODE = 'staff_texts_stopped';
/** Twilio's answer when the person has replied STOP to this number. */
export const TWILIO_STOPPED = 21610;

// Exactly what order-notify sends for an online order.
const ORDER_TEXTS = new Set(['order_confirmation', 'order_ready']);

/**
 * @param {{ from?: string, usFrom?: string, type?: string, source?: string|null, staffConsent?: boolean, staffOn?: boolean }} p
 *   from: the number it would go from. usFrom: the US number. source: where the order was placed, given
 *   only by our own server (order-notify), never by a browser. staffConsent: this number's owner checked the
 *   box, read by the server from the stored row, never from the caller.
 */
export function usTextAllowed({ from = '', usFrom = '', type = '', source = null, staffConsent = false, staffOn = US_STAFF_TEXTS_ON } = {}) {
  if (!usFrom || from !== usFrom) return true;
  if (isStaffText(type)) return staffOn === true && staffConsent === true;
  return source === 'online' && ORDER_TEXTS.has(String(type));
}

/** Why a text was not allowed, in words and as a code: a person who has not said yes is told apart. */
export function usTextRefusal({ type = '', staffOn = US_STAFF_TEXTS_ON } = {}) {
  return staffOn && isStaffText(type)
    ? { error: STAFF_NOT_ON_WORDS, code: STAFF_NOT_ON_CODE }
    : { error: US_TEXT_WORDS, code: US_TEXT_CODE };
}

/**
 * What a manager is told after texting a team at a US venue. reasons: [{ name, error }], one per person whose
 * text was refused. '' when none was refused for these two reasons.
 */
export function notTextedWords(reasons = []) {
  const who = (words) => {
    const names = reasons.filter((r) => r?.error === words).map((r) => String(r.name || 'Someone').trim());
    return names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
  };
  const notOn = who(STAFF_NOT_ON_WORDS); const stopped = who(STAFF_STOPPED_WORDS);
  const said = [notOn && `Not texted, because they have not turned on texts in the staff app: ${notOn}`, stopped && `Not texted, because they opted out by replying STOP: ${stopped}`].filter(Boolean);
  if (said.length) return said.join('. ');
  return reasons.some((r) => r?.error === US_TEXT_WORDS) ? 'Nobody was texted: texts to US staff are not switched on yet' : '';
}
