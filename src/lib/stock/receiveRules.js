/**
 * stock/receiveRules.js: the ONE way to receive a supplier delivery in Back Office (14 Dec 2026,
 * owner's rule: no feature only for many sites).
 *
 * Before this, a delivery could be received two ways that behaved differently:
 *   - Purchasing > Deliveries, Receive (purchasing/ReceivePanel.jsx): the temperature (over 8 C is
 *     turned away), Dry goods, Save for later, Not coming (a credit request), Add a line (a substitute,
 *     with the allergen notice) and a photo of the note. No choice of where it lands.
 *   - Purchasing > Orders, Accept delivery (purchasing/PurchaseOrdersSite.jsx, one site companies): the
 *     stock area it lands in, short and changed price marked, an invoice attached at once. None of the
 *     Deliveries rules.
 * Both now open the same panel (ReceivePanel.jsx) with these rules, for one site and many sites alike.
 * Pure: no React, no Supabase, so node --test drives every rule (oneWayToReceive.test.js).
 */
import { tempCheck, ACCEPT_MAX_C } from './purchasingWords.js';

/**
 * Every rule the receive panel applies, whichever screen opened it. The test pins each one in the panel
 * and fails if a screen receives in any other way, so the two paths cannot drift apart again.
 */
export const RECEIVE_RULES = Object.freeze([
  Object.freeze({ id: 'count_and_price', words: 'Each line: the packs that came and the price on the note. A clean delivery needs no typing.' }),
  Object.freeze({ id: 'marks', words: 'A short line and a changed price are marked.' }),
  Object.freeze({ id: 'lands_in', words: 'Pick the stock area the delivery lands in. The receiving area is picked first.' }),
  Object.freeze({ id: 'temperature', words: `Type the temperature, or tick Dry goods. Over ${ACCEPT_MAX_C} C the delivery is turned away and nothing is booked.` }),
  Object.freeze({ id: 'save_for_later', words: 'Save for later keeps what was typed. Nothing is in stock until Finish.' }),
  Object.freeze({ id: 'not_coming', words: 'Not coming on a short line raises a credit request.' }),
  Object.freeze({ id: 'add_a_line', words: 'Add a line for a product that came instead, with the allergen notice.' }),
  Object.freeze({ id: 'photo', words: 'A photo of the note is kept on the order as soon as it is picked. It is paperwork only.' }),
  Object.freeze({ id: 'kitchen', words: 'An order from the central kitchen is received in Transfers, never here.' }),
  Object.freeze({ id: 'balance_order', words: 'A short line moves to a balance order. Each line is received once.' }),
  Object.freeze({ id: 'no_order', words: 'Receive with no order and Shop buy go to Invoices, Scan or upload.' }),
]);

/** The line under the panel's title. */
export const RECEIVE_INTRO = 'Check each line against the delivery note. Change a quantity that differs and a price that changed. A short line moves to a balance order. Each line is received once.';

/** The words of the Lands in choice. */
export const LANDS_IN_HINT = 'The stock area this delivery goes into. Move it on with a transfer.';
export const OWN_AREA_WORDS = "Each item's own area";

const asNum = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/**
 * What the panel starts with for each line (po_lines rows): what was saved for later (qty_draft), else
 * what is still to come (ordered less received), never below 0; the price is the order's.
 * Answer { [lineId]: { qty: '4', price: '12.5' } } (strings: they are typed into boxes).
 */
export function receiveSeed(lines) {
  const out = {};
  for (const l of Array.isArray(lines) ? lines : []) {
    if (!l || l.id == null) continue;
    const qty = l.qty_draft != null ? asNum(l.qty_draft) : Math.max(0, asNum(l.qty_packs) - asNum(l.qty_received));
    out[l.id] = { qty: String(qty), price: String(l.unit_price ?? '') };
  }
  return out;
}

/**
 * The Lands in choice for a site's areas ({ id, name, isReceiving }): the options in order, and the one
 * picked first. The receiving area is picked first; with no receiving area the first option is "Each
 * item's own area" (id ''), which is what the database does with no area. No areas: no choice at all.
 */
export function landingChoice(areas) {
  const list = (Array.isArray(areas) ? areas : []).filter((a) => a && a.id);
  if (!list.length) return { show: false, options: [], initial: '' };
  const receiving = list.find((a) => a.isReceiving) || null;
  const options = [
    ...(receiving ? [] : [{ id: '', label: OWN_AREA_WORDS }]),
    ...list.map((a) => ({ id: a.id, label: `${a.name}${a.isReceiving ? ' (receiving)' : ''}` })),
  ];
  return { show: true, options, initial: receiving ? receiving.id : '' };
}

/** The area sent with the receive: the one picked, or null (the database then uses the receiving area). */
export const areaIdOf = (landArea) => (landArea ? String(landArea) : null);

/**
 * Can Finish book the delivery? null when it can, else { code, words }:
 *   kitchen   an order from the central kitchen (the panel says KITCHEN_RECEIVE_WORDS);
 *   no_temp   no temperature typed and Dry goods not ticked;
 *   too_warm  over 8 C: turn the delivery away, nothing is booked.
 */
export function receiveBlock({ internal = false, temp = '', dry = false } = {}) {
  if (internal) return { code: 'kitchen', words: '' };
  const t = tempCheck(temp, dry);
  if (!t.known) return { code: 'no_temp', words: 'Type the temperature, or tick Dry goods.' };
  if (t.tooWarm) return { code: 'too_warm', words: `Over ${ACCEPT_MAX_C} C: turn the delivery away. Nothing is booked.` };
  return null;
}

/**
 * The marks of one line: short (packs fewer than ordered) and priceChanged (the note's price is not the
 * order's). entry is the panel's { qty, price } for the line.
 */
export function lineMarks(line, entry) {
  const ordered = asNum(line?.qty_packs);
  const qty = asNum(entry?.qty);
  const short = Math.max(0, ordered - qty);
  const typed = entry?.price;
  const priceChanged = typed !== undefined && typed !== null && String(typed).trim() !== '' && asNum(typed) !== asNum(line?.unit_price);
  return { short, priceChanged };
}

/** What receivePurchaseOrder is given: one receipt a line, the packs that came and the price (a blank price keeps the order's). */
export function receiptsOf(lines, got) {
  return (Array.isArray(lines) ? lines : []).map((l) => {
    const g = got?.[l.id] || {};
    const price = g.price === '' || g.price === undefined || g.price === null ? null : Number(g.price);
    return { lineId: l.id, qtyPacks: asNum(g.qty), unitPrice: price };
  });
}

/** The toast once a delivery is booked (receivePurchaseOrder's answer). */
export function receivedWords(data) {
  const n = Number(data?.shortedCount) || 0;
  return n ? `Received. ${n} short line${n === 1 ? '' : 's'} moved to a balance order.` : 'Received into stock.';
}
