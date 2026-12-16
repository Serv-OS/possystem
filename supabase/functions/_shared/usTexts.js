// What may go out from the US number (Peter, 16 Dec 2026).
//
// US carriers deliver a text only from a campaign they approved, for what that campaign says. Ours
// (Twilio A2P, resubmitted 16 Dec 2026) says: order texts to a guest who ordered on a restaurant's online
// ordering page and typed their own number there. Nothing else. Staff schedules and PINs, loyalty welcome,
// marketing, bookings, the waitlist, reviews, alerts, and orders taken at the POS, kiosk or a table would
// break it and could get the number shut off, so they are not sent from it. Today they are refused by the
// carriers anyway, and still charged.
//
// Every place that sends asks usTextAllowed first. When the campaign is widened, this list is the one
// place to change. A text from the UK number is never touched.

export const US_TEXT_WORDS = 'Not sent: texts at US venues are only for online orders for now.';
export const US_TEXT_CODE = 'us_online_orders_only';

const ORDER_TEXTS = new Set(['order_confirmation', 'order_ready', 'order_status']);

/**
 * @param {{ from?: string, usFrom?: string, type?: string, source?: string|null }} p
 *   from: the number it would go from. usFrom: the US number. source: where the order was placed, given
 *   only by our own server (order-notify), never by a browser.
 */
export function usTextAllowed({ from = '', usFrom = '', type = '', source = null } = {}) {
  if (!usFrom || from !== usFrom) return true;
  return source === 'online' && ORDER_TEXTS.has(String(type));
}
