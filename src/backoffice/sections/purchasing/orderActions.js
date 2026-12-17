// purchasing/orderActions.js: the one send step the company Purchasing screens share (multi site
// stock Drop 3, v5.11.96): after the database answered `send: true` (approve, send anyway), the order
// is emailed through po-send at its own site. The answer's words are cleaned for a toast.
//
// 5.12.318: submitAndSend is the whole of Send for one saved order (Orders > New order, Change order, Send
// to supplier, Mark sent): the database decides first (the maximum, the delivery fee, paused items, the
// approval limit), and only an order it lets go is emailed or marked sent.

import { supabase } from '../../../lib/supabase';
import { fnErrorText, setPOStatus } from '../../../lib/stock/purchasing';
import { stockApi } from '../../../lib/stock/stockApi';

export async function sendOrderEmail(poId, locationId) {
  if (!supabase) return { error: new Error('No database') };
  const { data: res, error } = await supabase.functions.invoke('po-send', { body: { po_id: poId, location_id: locationId } });
  if (!error && res?.ok) return { error: null, to: res.to || null };
  return { error: new Error(await fnErrorText(res, error, 'the email could not be sent')) };
}

/**
 * Send one saved DRAFT. Answers { state, error, poId, approvers, orderBy, to }:
 *   'sent'         emailed (to), or marked sent when email is false
 *   'approval'     over the approval limit: held back until somebody else says yes
 *   'internal'     it went to the central kitchen inside ServOS
 *   'not_emailed'  on the books as sent, the email did not go (error says why): Resend to supplier
 *   'refused'      nothing was sent (error says why); the order is still a draft
 * held: the order's approval is waiting or sent back now. The database keeps that mark on the order even when
 * it is under the limit now (changed to less, or the limit was raised) and then will not let it be marked
 * sent, so the supplier would get an order ServOS still calls a draft. Such an order is cancelled and
 * written again: copy() saves the same order as a new one and answers its id. (A database with 20270203a
 * clears the mark itself and says so: cleared.)
 */
export async function submitAndSend({ poId, locationId, email = true, held = false, copy = null }) {
  let id = poId;
  let sub = await stockApi.submitOrder(id);
  // 20270203a answers cleared: the database took the waiting mark off itself, so the order just goes
  if (held && !sub.error && sub.data?.send && !sub.data.cleared && typeof copy === 'function') {
    const off = await stockApi.decideOrder(id, 'cancel');
    if (off.error) return { state: 'refused', error: off.error, poId: id };
    id = await copy();
    if (!id) return { state: 'refused', error: new Error('The order was not saved. Try again.'), poId: null };
    sub = await stockApi.submitOrder(id);
  }
  // a database without the order rules yet: the order goes as it always did
  if (sub.error && !sub.needsUpdate) return { state: 'refused', error: sub.error, poId: id };
  if (sub.data?.needs_approval) return { state: 'approval', poId: id, approvers: sub.data.approvers || [], orderBy: sub.data.order_by_at || null };
  if (sub.data?.internal) return { state: 'internal', poId: id };
  if (!email) {
    const { error } = await setPOStatus(id, 'SENT', locationId);
    return error ? { state: 'refused', error, poId: id } : { state: 'sent', poId: id, to: null };
  }
  const s = await sendOrderEmail(id, locationId);
  if (!s.error) return { state: 'sent', poId: id, to: s.to };
  // v5.11.64: the order is real even when the email is not. It is kept on the books as SENT, so it counts as
  // on order and Resend to supplier is there once the address is fixed.
  const { error } = await setPOStatus(id, 'SENT', locationId);
  return { state: error ? 'refused' : 'not_emailed', error: s.error, poId: id };
}

/**
 * Cancel an order. One waiting for approval (or sent back) is cancelled through its approval, so nobody is
 * asked about it again and the order by time never sends it; any other order not received yet is marked
 * cancelled, as it always was. held: its approval is waiting or sent back.
 */
export async function cancelOrder({ poId, locationId, held = false }) {
  const r = held ? await stockApi.decideOrder(poId, 'cancel') : await setPOStatus(poId, 'CANCELLED', locationId);
  return { error: r?.error || null };
}
