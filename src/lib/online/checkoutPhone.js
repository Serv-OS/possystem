// 5.12.309 (Peter, 16 Dec 2026: "they have to put their number in to receive them or don't put the
// number in"; "yes optional"): the Phone box on the online checkout.
//
// At a US venue giving the number is agreeing to order texts (smsConsent.js), so a pickup order must
// not force it: an empty box places the order and no text is sent. A delivery still needs a number,
// for the driver. A number typed at a US venue is read the US way, so "(801) 555-1234", the way the
// box itself shows it, is a good number (it was refused: only digits and spaces passed).
// Every other venue keeps the rule it had, letter for letter.
//
// One rule for the Continue button and for the words that say what is missing.
import { isUsSmsVenue } from '../smsConsent.js';
import { toE164 } from '../../../supabase/functions/_shared/regionPack.js';

const OLD_RULE = /^\+?[0-9 ]{7,}$/;

export const PHONE_CHECK_WORDS = 'Please check your phone number';
export const PHONE_CHECK_OR_EMPTY_WORDS = 'Please check your phone number, or leave it empty to get no texts';

/**
 * @param {{ phone?: string, venue?: object|string, isDelivery?: boolean }} p
 * @returns {{ required: boolean, ok: boolean, send: string, problem: string|null }}
 *   required: the box has its star. ok: checkout may go on. send: what goes on the order ('' = none).
 *   problem: words for a number that was typed but cannot be read, else null.
 */
export function checkoutPhone({ phone, venue, isDelivery = false } = {}) {
  const typed = String(phone ?? '');
  if (!isUsSmsVenue(venue)) {
    return { required: true, ok: OLD_RULE.test(typed), send: typed.replace(/\s+/g, ''), problem: null };
  }
  const required = !!isDelivery;
  if (!typed.trim()) return { required, ok: !required, send: '', problem: null };
  const read = toE164(typed, 'USD');
  if (read) return { required, ok: true, send: read, problem: null };
  return { required, ok: false, send: '', problem: required ? PHONE_CHECK_WORDS : PHONE_CHECK_OR_EMPTY_WORDS };
}
