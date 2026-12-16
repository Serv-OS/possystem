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
 *
 * Review fixes (14 Dec 2026):
 *   - a US site reads and types the temperature in F and turns a chilled delivery away above 45 F (the
 *     Food Code rule in ops/temp.js); every other site keeps C and 8 C (receiveTempRule).
 *   - a packs or price box that is not a number of 0 or more stops Finish with plain words (receiveBlock),
 *     and receivePurchaseOrder refuses such a receipt before it writes anything (receiptProblem).
 *   - Not coming is asked once a line: the packs already asked on this order (askedByLine, read again when
 *     the panel opens) take the button away, and Finish leaves them off the balance order (balancePacks),
 *     so goods the supplier said are not coming never count as on order.
 * Review fixes (15 Dec 2026): a line already booked into stock by an earlier Finish starts with the packs
 *   booked then and is locked (receiveSeed, BOOKED_LINE_WORDS); after a Finish that booked the stock but
 *   did not finish the order, every box is locked and Finish again sends exactly the same figures
 *   (RETRY_LOCKED_WORDS). receivePurchaseOrder keeps a booked line's figure whatever it is sent.
 * Review fixes (15 Dec 2026, round 2):
 *   - once part of an open order is booked, a line that is not booked was counted as none by that try (one
 *     stock call books every line counted above 0). It starts at 0 and is locked (held: HELD_LINE_WORDS),
 *     where it used to start at everything still to come and be booked in full on Finish.
 *   - a line booked by its stock movement whose order line did not save starts with the price it was
 *     booked at (purchasing.bookedOnOrder prices), not the order's.
 *   - an order received already or cancelled cannot be received again (canReceiveStatus,
 *     orderClosedWords): the panel says so and Finish is off, and receivePurchaseOrder refuses it, where a
 *     stale Deliveries or Orders row made a second balance order.
 */
import { ACCEPT_MAX_C, ACCEPT_MAX_F, deliveryTempRule, deliveryTempCheck, tooWarmHint as hintOf, tooWarmWords } from './deliveryTempRule.js';
import { balanceNotMadeWords, keptBookedWords, keptHeldWords, askedByLine, balancePacks } from './purchasingRules.js';
import { activeText } from '../venueWords.js';   // 5.12.314: UK and US words

/** A US site turns a chilled delivery away above this many F (receiveTempRule). */
export { ACCEPT_MAX_F };

/**
 * Every rule the receive panel applies, whichever screen opened it. The test pins each one in the panel
 * and fails if a screen receives in any other way, so the two paths cannot drift apart again.
 */
export const RECEIVE_RULES = Object.freeze([
  Object.freeze({ id: 'count_and_price', words: 'Each line: the packs that came and the price on the note. A clean delivery needs no typing.' }),
  Object.freeze({ id: 'marks', words: 'A short line and a changed price are marked.' }),
  Object.freeze({ id: 'lands_in', words: 'Pick the stock area the delivery lands in. The receiving area is picked first.' }),
  Object.freeze({ id: 'temperature', words: `Type the temperature, or check the Dry goods box. Over ${ACCEPT_MAX_C} C (${ACCEPT_MAX_F} F at a US site) the delivery is turned away and nothing is booked.` }),
  Object.freeze({ id: 'save_for_later', words: 'Save for later keeps what was typed. Nothing is in stock until Finish.' }),
  Object.freeze({ id: 'not_coming', words: 'Not coming on a short line raises a credit request, once. Those packs are not put on a balance order.' }),
  Object.freeze({ id: 'add_a_line', words: 'Add a line for a product that came instead, with the allergen notice.' }),
  Object.freeze({ id: 'photo', words: 'A photo of the note is kept on the order as soon as it is picked. It is paperwork only.' }),
  Object.freeze({ id: 'kitchen', words: 'An order from the central kitchen is received in Transfers, never here.' }),
  Object.freeze({ id: 'balance_order', words: 'A short line moves to a balance order. Each line is received once.' }),
  Object.freeze({ id: 'booked_once', words: 'A line booked into stock by an earlier Finish keeps that figure and price and is locked. A line counted as none then stays at 0 and is locked. After a Finish that booked the stock but did not finish the order, every figure is locked and Finish again sends the same.' }),
  Object.freeze({ id: 'closed_order', get words() { return activeText('An order received already or [[cancelled]] cannot be received again. The panel says so and Finish is off.'); } }),
  Object.freeze({ id: 'booked_no_temp', words: 'An order part booked already asks for no temperature: its goods are in stock and cannot be turned away.' }),
  Object.freeze({ id: 'numbers', words: 'Packs and prices are numbers of 0 or more. A comma is read as a point.' }),
  Object.freeze({ id: 'no_order', words: 'Receive with no order and Shop buy go to Invoices, Scan or upload.' }),
]);

/** The line under the panel's title. */
export const RECEIVE_INTRO = 'Check each line against the delivery note. Change a quantity that differs and a price that changed. A short line moves to a balance order. Each line is received once.';

/** The words of the Lands in choice. */
export const LANDS_IN_HINT = 'The stock area this delivery goes into. Move it on with a transfer.';
export const OWN_AREA_WORDS = "Each item's own area";

const asNum = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const blank = (v) => v === '' || v === undefined || v === null || String(v).trim() === '';

/**
 * The temperature rule of a delivery to one site, by the site's currency (a USD site is a US site). A US
 * site reads and types F: a chilled delivery is turned away above 45 F, as the Food Code delivery rule says
 * (ops/temp.js US_TYPE_DEFAULTS.delivery: '41°F, reject above 45°F'). Every other site types C and turns it
 * away over 8 C, exactly as before. The reading is a gate only here (the panel stores nothing), so it is
 * checked in the unit typed.
 * 14 Dec 2026 (round 3): the rule is deliveryTempRule.js, ONE file shared with the Manager app phone and
 * its server (manager-approve po.receive), so the phone can never check another way.
 */
export const receiveTempRule = deliveryTempRule;

/** The reading against the site's rule: { known, tooWarm } (Dry goods needs no reading). */
export const receiveTempCheck = deliveryTempCheck;

/** The words under the temperature box when it is too warm: 'Over 8 C: turn it away.' ('Over 45 F' at a US site). */
export const tooWarmHint = hintOf;

/**
 * What the panel starts with for each line (po_lines rows of an open order): what was saved for later
 * (qty_draft), else what is still to come (ordered less received), never below 0; the price is the order's.
 * 15 Dec 2026 (review): a line already booked into stock by an earlier try (a Finish whose order lines or
 * order did not save) starts with the packs booked then and is marked booked: true, so the panel locks it.
 * booked: { [lineId]: packs } (purchasing.bookedOnOrder, which also finds a line whose order line did not
 * save); without it, a line's own qty_received above 0 is that figure (on an open order only a try whose
 * stock was booked writes it). Before, such a line started at 0 and Finish wrote 0 received over it.
 * Round 2: prices { [lineId]: price } (bookedOnOrder) is the price a line booked by its stock movement was
 * booked at (its order line did not save, so its own price is still the order's). Once any line is booked,
 * every other line was counted as none by that try: it starts at 0, booked: true and held: true (locked,
 * HELD_LINE_WORDS), never at everything still to come.
 * Answer { [lineId]: { qty: '4', price: '12.5' } } (strings: they are typed into boxes), with booked: true
 * on a booked or held line and held: true on a held line.
 */
export function receiveSeed(lines, booked = null, prices = null) {
  const out = {};
  const list = (Array.isArray(lines) ? lines : []).filter((l) => l && l.id != null);
  const hadOf = (l) => (booked && Number(booked[l.id]) > 0 ? Number(booked[l.id]) : asNum(l.qty_received) > 0 ? asNum(l.qty_received) : null);
  const partly = list.some((l) => hadOf(l) != null);
  for (const l of list) {
    const had = hadOf(l);
    const price = String(l.unit_price ?? '');
    if (had != null) {
      const at = asNum(l.qty_received) > 0 || prices?.[l.id] == null || prices[l.id] === '' ? price : String(prices[l.id]);
      out[l.id] = { qty: String(had), price: at, booked: true };
      continue;
    }
    if (partly) { out[l.id] = { qty: '0', price, booked: true, held: true }; continue; }
    const qty = l.qty_draft != null ? asNum(l.qty_draft) : Math.max(0, asNum(l.qty_packs) - asNum(l.qty_received));
    out[l.id] = { qty: String(qty), price };
  }
  return out;
}

/** The words under a line already booked into stock: its boxes are locked. */
export const BOOKED_LINE_WORDS = 'Already booked into stock. It cannot change.';

/** The words under a line counted as none by the try that booked the rest: it stays at 0, locked. */
export const HELD_LINE_WORDS = 'Counted as none when the rest was booked into stock. It cannot change.';

/** The notice over the lines when part of the delivery is booked already (a receive that did not finish). */
export const BOOKED_ORDER_WORDS = 'Part of this delivery is already booked into stock by an earlier receive that did not finish. Every line keeps the figure of that receive and is locked. Press Finish to finish the order: nothing is booked twice, and short lines go on a balance order.';

/** The order statuses a delivery can be received against. */
export const OPEN_TO_RECEIVE = Object.freeze(['SENT', 'PARTIAL']);

/** Can a delivery be received against an order of this status? */
export const canReceiveStatus = (status) => OPEN_TO_RECEIVE.includes(String(status || '').toUpperCase());

/**
 * The words when an order is not open to receive (receivePurchaseOrder refuses it, the panel shows it):
 *   'This order was received already. Nothing was booked.'
 */
export function orderClosedWords(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'RECEIVED') return 'This order was received already. Nothing was booked.';
  if (s === 'CANCELLED') return activeText('This order was [[cancelled]]. Nothing was booked.');
  if (s === 'DRAFT') return 'This order has not been sent yet. Nothing was booked.';
  return 'This order cannot be received now. Nothing was booked.';
}

/**
 * The notice on a receive panel opened on an order that is not open to receive (a stale Deliveries or
 * Orders row). 16 Dec 2026 (review, round 3): nothing was tried, so it never says "Nothing was booked" (read
 * as "the earlier receive booked nothing", a manager could book the goods again another way). That ending
 * stays on the refusal of a Finish (orderClosedWords).
 *   'This order was received already. Its stock is in. There is nothing more to receive.'
 */
export function orderClosedPanelWords(status) {
  const s = String(status || '').toUpperCase();
  if (s === 'RECEIVED') return 'This order was received already. Its stock is in. There is nothing more to receive.';
  if (s === 'CANCELLED') return activeText('This order was [[cancelled]]. There is nothing to receive.');
  if (s === 'DRAFT') return 'This order has not been sent yet. There is nothing to receive until it is sent.';
  return 'This order cannot be received now. There is nothing to receive.';
}

/**
 * 16 Dec 2026 (review, round 3): on an order part booked already, no temperature is asked again. The goods
 * are in stock, so they cannot be turned away (the Ops tablet and the phone refuse a reject the same way),
 * and a warm reading typed now could only grey out Finish. Shown in place of the temperature box.
 */
export const BOOKED_NO_TEMP_WORDS = 'No temperature is needed: part of this delivery is in stock already, so it cannot be turned away. The first check is kept.';

/** The notice when Finish booked the stock but did not finish the order: every box is locked until it does. */
export const RETRY_LOCKED_WORDS = 'The figures are locked: Finish again sends exactly what was booked.';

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
 * The first packs or price box that is not a number of 0 or more, in words, else null. An empty packs box
 * is 0 packs; an empty price keeps the order's price. lines: po_lines rows; got: the panel's { qty, price }.
 */
export function badNumberWords(lines, got) {
  for (const l of Array.isArray(lines) ? lines : []) {
    const g = got?.[l?.id] || {};
    const what = String(l?.description || '').trim() || 'A line';
    const q = blank(g.qty) ? 0 : Number(g.qty);
    if (!Number.isFinite(q) || q < 0) return `${what}: type the packs that came as a number, 0 or more.`;
    const p = blank(g.price) ? 0 : Number(g.price);
    if (!Number.isFinite(p) || p < 0) return `${what}: type the price a pack as a number, 0 or more.`;
  }
  return null;
}

/**
 * Can Finish book the delivery? null when it can, else { code, words }:
 *   kitchen     an order from the central kitchen (the panel says KITCHEN_RECEIVE_WORDS);
 *   bad_number  a packs or price box that is not a number of 0 or more (badNumberWords);
 *   no_temp     no temperature typed and Dry goods not ticked;
 *   too_warm    over 8 C (over 45 F at a US site): turn the delivery away, nothing is booked.
 * currency is the site's (receiveTempRule); lines and got are the panel's lines and boxes. booked: part of
 * the order is booked already (16 Dec 2026, round 3): no temperature is asked, so neither no_temp nor
 * too_warm can stop Finish.
 */
export function receiveBlock({ internal = false, temp = '', dry = false, currency = null, lines = null, got = null, booked = false } = {}) {
  if (internal) return { code: 'kitchen', words: '' };
  const bad = badNumberWords(lines, got);
  if (bad) return { code: 'bad_number', words: bad };
  if (booked) return null;   // part booked already: no temperature is asked again (BOOKED_NO_TEMP_WORDS)
  const t = receiveTempCheck(temp, dry, currency);
  if (!t.known) return { code: 'no_temp', words: 'Type the temperature, or check the Dry goods box.' };
  if (t.tooWarm) return { code: 'too_warm', words: tooWarmWords(currency) };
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

/**
 * The packs already asked as not coming on this order, by order line (askedByLine), and the packs a line
 * still waits for on a balance order (balancePacks). 16 Dec 2026 (review, round 3): the body lives in
 * purchasingRules.js (supabase/functions/_shared) so the Manager app's server leaves Not coming packs off
 * the balance order exactly as Back Office and the Ops tablet do.
 */
export { askedByLine, balancePacks };

/** The packs of a short line that may still be asked as not coming: short, less what was asked already. */
export const notComingLeft = (line, entry, asked = 0) => Math.max(0, lineMarks(line, entry).short - Math.max(0, asNum(asked)));

/** The packs of a short line that are not coming (asked as a credit): never more than it is short. */
export const notComingOf = (line, entry, asked = 0) => Math.min(lineMarks(line, entry).short, Math.max(0, asNum(asked)));

/**
 * What receivePurchaseOrder is given: one receipt a line, the packs that came and the price (a blank price
 * keeps the order's), and notComingPacks when packs of a short line were asked as not coming (asked:
 * askedByLine plus this panel's own). Text that is not a number stays NaN, so it is refused, never read as 0.
 */
export function receiptsOf(lines, got, asked = null) {
  return (Array.isArray(lines) ? lines : []).map((l) => {
    const g = got?.[l.id] || {};
    const price = blank(g.price) ? null : Number(g.price);
    const out = { lineId: l.id, qtyPacks: blank(g.qty) ? 0 : Number(g.qty), unitPrice: price };
    const gone = notComingOf(l, g, asked?.[l.id]);
    if (gone > 0) out.notComingPacks = gone;
    return out;
  });
}

/**
 * receivePurchaseOrder's own check of the receipts it is given, before it writes anything: the words of
 * the first one whose packs, price or not coming packs is not a number of 0 or more, else null.
 */
export function receiptProblem(receipts) {
  for (const r of Array.isArray(receipts) ? receipts : []) {
    if (!r) continue;
    const q = Number(r.qtyPacks ?? 0);
    if (!Number.isFinite(q) || q < 0) return 'A received quantity is not a number of 0 or more. Nothing was received.';
    if (!(r.unitPrice === null || r.unitPrice === undefined || r.unitPrice === '')) {
      const p = Number(r.unitPrice);
      if (!Number.isFinite(p) || p < 0) return 'A price is not a number of 0 or more. Nothing was received.';
    }
    const n = Number(r.notComingPacks ?? 0);
    if (!Number.isFinite(n) || n < 0) return 'A number of packs not coming is not a number of 0 or more. Nothing was received.';
  }
  return null;
}

/**
 * The toast once a delivery is booked (receivePurchaseOrder's answer). 14 Dec 2026 (round 3): a balance
 * order that did not save (data.balanceFailed short lines) is said, never 'moved to a balance order'; the
 * panel shows it as a warning (receivedTone).
 */
export function receivedWords(data) {
  const n = Number(data?.shortedCount) || 0;
  const gone = Number(data?.notComingCount) || 0;
  const failed = Number(data?.balanceFailed) || 0;
  const base = failed ? `Received into stock. ${balanceNotMadeWords(failed)}`
    : n ? `Received. ${n} short line${n === 1 ? '' : 's'} moved to a balance order.` : 'Received into stock.';
  const withGone = gone ? `${base} The packs not coming are on a credit request, not on order.` : base;
  // 15 Dec 2026 (review): a line booked by an earlier try keeps the packs booked then, and a line counted as
  // none by that try stays at 0 (receivePurchaseOrder)
  const kept = [keptBookedWords(data?.keptBooked), keptHeldWords(data?.keptHeld)].filter(Boolean).join(' ');
  return kept ? `${withGone} ${kept}` : withGone;
}

/** The toast's tone: 'warning' when short lines are not on order (no balance order), else 'success'. */
export const receivedTone = (data) => (Number(data?.balanceFailed) > 0 ? 'warning' : 'success');
