// src/lib/stock/oneWayToReceive.test.js
//
// 14 Dec 2026 (owner's rule: no feature only for many sites): ONE way to receive a supplier delivery.
// Purchasing > Deliveries (Receive) and Purchasing > Orders (Accept delivery) used to behave differently:
// Deliveries had the temperature, Dry goods, Save for later, Not coming, Add a line and the photo of the
// note; Orders had the Lands in choice and the short and price marks. Both now open the same panel
// (purchasing/ReceivePanel.jsx) with the same props, for one site and many sites, and every rule is the
// panel's (lib/stock/receiveRules.js). This test fails if:
//   - a screen receives any other way (receivePurchaseOrder or savePartReceive outside the panel),
//   - a screen opens the panel with a prop the other does not pass (a per screen switch of rules),
//   - the panel loses a rule, or gains one that is not pinned here,
//   - the panel treats one site and many sites differently.
// The pure rules are run; the screens are pinned by their source text (the repo's way for JSX).
// Review fixes (14 Dec 2026): a US site's temperature is in F (turned away above 45 F, UK sites keep 8 C);
// the packs, price and temperature boxes clean what is typed and Finish refuses a box that is not a
// number; Not coming is asked once a line and its packs stay off the balance order (receiveBooking.test.js
// runs receivePurchaseOrder itself against an in memory database for that).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RECEIVE_RULES, RECEIVE_INTRO, LANDS_IN_HINT, OWN_AREA_WORDS, ACCEPT_MAX_F,
  receiveSeed, landingChoice, areaIdOf, receiveBlock, lineMarks, receiptsOf, receivedWords,
  receiveTempRule, receiveTempCheck, tooWarmHint, badNumberWords, receiptProblem,
  askedByLine, notComingLeft, notComingOf, balancePacks, BOOKED_LINE_WORDS, BOOKED_ORDER_WORDS, RETRY_LOCKED_WORDS,
  HELD_LINE_WORDS, OPEN_TO_RECEIVE, canReceiveStatus, orderClosedWords, orderClosedPanelWords, BOOKED_NO_TEMP_WORDS,
} from './receiveRules.js';
import * as shared from './purchasingRules.js';
import { ACCEPT_MAX_C } from './purchasingWords.js';
import { US_TYPE_DEFAULTS, TYPE_DEFAULTS, fToC } from '../ops/temp.js';

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const PANEL = 'backoffice/sections/purchasing/ReceivePanel.jsx';
// the screens a person receives from, one site and many sites
const SCREENS = {
  deliveries: 'backoffice/sections/purchasing/StockDeliveries.jsx', // Purchasing > Deliveries, every company
  orders: 'backoffice/sections/purchasing/PurchaseOrdersSite.jsx', // Purchasing > Orders when the scope could not be read
  ordersCompany: 'backoffice/sections/purchasing/OrdersCompany.jsx', // Purchasing > Orders, every company (5.12.318)
};
// code with the comments taken out (a word in a comment is not a call)
const code = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|[^:'"`])\/\/.*$/, '$1')).join('\n');
const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
  const p = path.join(dir, e.name);
  return e.isDirectory() ? walk(p) : (/\.(jsx?|tsx?)$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : []);
});

/** The attribute names of every <Tag ... /> in a source text (braces counted, so arrow functions are fine). */
function tagProps(src, tag) {
  const out = [];
  let at = src.indexOf(`<${tag} `);
  while (at >= 0) {
    let i = at + tag.length + 1;
    let depth = 0;
    let top = ''; // the tag's text outside any { } (what is inside a { } is never an attribute name)
    for (; i < src.length; i += 1) {
      const ch = src[i];
      if (depth === 0 && src.startsWith('/>', i)) break;
      if (ch === '{') { if (depth === 0) top += '{'; depth += 1; continue; }
      if (ch === '}') { depth -= 1; continue; }
      if (depth === 0) top += ch;
    }
    out.push([...top.matchAll(/(?:^|\s)([A-Za-z]\w*)=\{/g)].map((m) => m[1]));
    at = src.indexOf(`<${tag} `, i);
  }
  return out;
}

// ── the rules, run ────────────────────────────────────────────────────────────────────────────────

test('receiveSeed: what was saved for later, else what is still to come; the order\'s price; a booked line keeps what was booked', () => {
  // nothing booked on the order: what was saved for later, else what is still to come, at the order's price
  assert.deepEqual(receiveSeed([
    { id: 'a', qty_packs: 4, qty_received: 0, unit_price: 12.5 },
    { id: 'c', qty_packs: 5, qty_received: 0, qty_draft: 3, unit_price: 1 },
    { id: 'e', qty_packs: 2, qty_received: 0, qty_draft: 0, unit_price: 0 },
  ]), { a: { qty: '4', price: '12.5' }, c: { qty: '3', price: '1' }, e: { qty: '0', price: '0' } });
  // 15 Dec 2026 (review): packs received on an open order were booked into stock by an earlier Finish that
  // did not finish (nothing else sets an open order part received): the line starts with them, locked. It
  // used to start at what is still to come (b: 4, d: 0), and Finish wrote that over the booked figure.
  // Round 2: that Finish booked every line counted above 0 in one stock call, so a line not booked was
  // counted as none then (a, c, e): 0, locked, held. They used to start at everything still to come (a: 4)
  // or what was saved for later (c: 3), and Finish booked goods that never came.
  assert.deepEqual(receiveSeed([
    { id: 'a', qty_packs: 4, qty_received: 0, unit_price: 12.5 },
    { id: 'b', qty_packs: 6, qty_received: 2, unit_price: 3 },
    { id: 'c', qty_packs: 5, qty_received: 0, qty_draft: 3, unit_price: 1 },
    { id: 'd', qty_packs: 2, qty_received: 3, unit_price: null },
    { id: 'e', qty_packs: 2, qty_received: 0, qty_draft: 0, unit_price: 0 },
    { id: 'f', qty_packs: 2, qty_received: 2, qty_draft: 1, unit_price: 4 },
  ]), {
    a: { qty: '0', price: '12.5', booked: true, held: true }, b: { qty: '2', price: '3', booked: true }, c: { qty: '0', price: '1', booked: true, held: true },
    d: { qty: '3', price: '', booked: true }, e: { qty: '0', price: '0', booked: true, held: true }, f: { qty: '2', price: '4', booked: true },
  });
  // the stock read (bookedOnOrder) finds a line whose order line did not save: it is booked too, at the price
  // it was booked at (prices); the other line was counted as none then
  assert.deepEqual(receiveSeed([{ id: 'a', qty_packs: 4, qty_received: 0, unit_price: 12.5 }, { id: 'b', qty_packs: 2, qty_received: 0, unit_price: 1 }], { a: 3 }, { a: 13 }),
    { a: { qty: '3', price: '13', booked: true }, b: { qty: '0', price: '1', booked: true, held: true } });
  // a saved line keeps its saved price whatever the stock read says
  assert.deepEqual(receiveSeed([{ id: 'a', qty_packs: 4, qty_received: 4, unit_price: 12.5 }], { a: 4 }, { a: 13 }), { a: { qty: '4', price: '12.5', booked: true } });
  assert.deepEqual(receiveSeed(null), {});
  assert.deepEqual(receiveSeed([null, { qty_packs: 1 }]), {}, 'a row with no id is left out');
});

test('an order received already or cancelled is not open to receive, and the words say so', () => {
  assert.deepEqual([...OPEN_TO_RECEIVE], ['SENT', 'PARTIAL']);
  assert.deepEqual(['SENT', 'PARTIAL', 'sent', 'RECEIVED', 'CANCELLED', 'DRAFT', null].map(canReceiveStatus), [true, true, true, false, false, false, false]);
  assert.equal(orderClosedWords('RECEIVED'), 'This order was received already. Nothing was booked.');
  assert.equal(orderClosedWords('CANCELLED'), 'This order was cancelled. Nothing was booked.');
  assert.equal(orderClosedWords('DRAFT'), 'This order has not been sent yet. Nothing was booked.');
  assert.equal(orderClosedWords('ODD'), 'This order cannot be received now. Nothing was booked.');
  // 16 Dec 2026 (round 3): the panel only opened on a stale row tried nothing, so it never says "Nothing was
  // booked" (read as if the earlier receive booked nothing); that ending is the refused Finish's only
  assert.equal(orderClosedPanelWords('RECEIVED'), 'This order was received already. Its stock is in. There is nothing more to receive.');
  assert.equal(orderClosedPanelWords('cancelled'), 'This order was cancelled. There is nothing to receive.');
  assert.equal(orderClosedPanelWords('DRAFT'), 'This order has not been sent yet. There is nothing to receive until it is sent.');
  assert.equal(orderClosedPanelWords(null), 'This order cannot be received now. There is nothing to receive.');
  for (const st of ['RECEIVED', 'CANCELLED', 'DRAFT', 'X']) assert.doesNotMatch(orderClosedPanelWords(st), /Nothing was booked/);
});

test('an order part booked already asks no temperature: Finish is never stopped by a missing or warm reading', () => {
  const lines = [{ id: 'a', description: 'Milk' }];
  const got = { a: { qty: '2', price: '4' } };
  assert.equal(receiveBlock({ temp: '', lines, got }).code, 'no_temp', 'not booked: the reading is asked, as before');
  assert.equal(receiveBlock({ temp: '9', currency: 'GBP', lines, got }).code, 'too_warm');
  assert.equal(receiveBlock({ temp: '', lines, got, booked: true }), null, 'booked: no reading needed');
  assert.equal(receiveBlock({ temp: '50', currency: 'USD', lines, got, booked: true }), null, 'booked: a warm reading can no longer turn it away');
  assert.equal(receiveBlock({ temp: '', lines, got: { a: { qty: 'x' } }, booked: true }).code, 'bad_number', 'a box that is not a number still stops it');
  assert.equal(receiveBlock({ internal: true, booked: true }).code, 'kitchen');
  assert.match(BOOKED_NO_TEMP_WORDS, /^No temperature is needed/);
});

test('askedByLine and balancePacks are one copy, shared with the Manager app server', () => {
  assert.equal(askedByLine, shared.askedByLine);
  assert.equal(balancePacks, shared.balancePacks);
});

test('landingChoice: the receiving area first; "Each item\'s own area" only when there is none; no areas, no choice', () => {
  const areas = [{ id: 'cel', name: 'Cellar' }, { id: 'rec', name: 'Goods in', isReceiving: true }, { id: 'bar', name: 'Bar' }];
  assert.deepEqual(landingChoice(areas), {
    show: true, initial: 'rec',
    options: [{ id: 'cel', label: 'Cellar' }, { id: 'rec', label: 'Goods in (receiving)' }, { id: 'bar', label: 'Bar' }],
  });
  const none = landingChoice([{ id: 'cel', name: 'Cellar' }]);
  assert.deepEqual(none, { show: true, initial: '', options: [{ id: '', label: OWN_AREA_WORDS }, { id: 'cel', label: 'Cellar' }] });
  for (const empty of [[], null, undefined, [null, { name: 'no id' }]]) assert.deepEqual(landingChoice(empty), { show: false, options: [], initial: '' });
  // the area sent: the one picked, else null (the database then uses the receiving area, as before the choice)
  assert.equal(areaIdOf('rec'), 'rec');
  assert.equal(areaIdOf(''), null);
  assert.equal(areaIdOf(null), null);
});

test('receiveBlock: a kitchen order, no temperature, or over 8 C stops Finish; Dry goods needs no temperature', () => {
  assert.equal(ACCEPT_MAX_C, 8);
  assert.deepEqual(receiveBlock({ internal: true, temp: '3' }), { code: 'kitchen', words: '' });
  assert.deepEqual(receiveBlock({ temp: '' }), { code: 'no_temp', words: 'Type the temperature, or check the Dry goods box.' });
  assert.deepEqual(receiveBlock({ temp: 'warm' }), { code: 'no_temp', words: 'Type the temperature, or check the Dry goods box.' });
  assert.deepEqual(receiveBlock({ temp: '8.1' }), { code: 'too_warm', words: 'Over 8 C: turn the delivery away. Nothing is booked.' });
  assert.equal(receiveBlock({ temp: '8' }), null, '8 C exactly is accepted');
  assert.equal(receiveBlock({ temp: '-18' }), null, 'frozen');
  assert.equal(receiveBlock({ temp: '', dry: true }), null, 'Dry goods');
  assert.equal(receiveBlock({ temp: '30', dry: true }), null, 'Dry goods ignores the box');
  assert.deepEqual(receiveBlock(), receiveBlock({}), 'no input is no temperature');
  // a UK (or Irish) site, said by its currency, is exactly as before
  for (const currency of ['GBP', 'EUR', null]) {
    assert.deepEqual(receiveBlock({ temp: '8.1', currency }), { code: 'too_warm', words: 'Over 8 C: turn the delivery away. Nothing is booked.' }, String(currency));
    assert.equal(receiveBlock({ temp: '4', currency }), null);
  }
});

test('a US site: the temperature is in F, and a chilled delivery is turned away above 45 F (the Food Code rule)', () => {
  assert.equal(ACCEPT_MAX_F, 45);
  // the same limit the Ops tablet holds for a US venue's deliveries
  assert.match(US_TYPE_DEFAULTS.delivery.guidance, new RegExp(`reject above ${ACCEPT_MAX_F}°F`));
  assert.match(TYPE_DEFAULTS.delivery.guidance, new RegExp(`≤${ACCEPT_MAX_C}°C`));
  assert.ok(fToC(ACCEPT_MAX_F) < ACCEPT_MAX_C, '45 F is under 8 C: the US line is not looser than the UK one');
  assert.deepEqual({ ...receiveTempRule('USD') }, { unit: 'F', max: 45, label: 'Temperature (F)' });
  assert.deepEqual({ ...receiveTempRule('GBP') }, { unit: 'C', max: 8, label: 'Temperature (C)' });
  // a good chilled reading at a US venue (38 F) is accepted; it was "Over 8 C" before
  assert.equal(receiveBlock({ temp: '38', currency: 'USD' }), null);
  assert.equal(receiveBlock({ temp: '41', currency: 'USD' }), null);
  assert.equal(receiveBlock({ temp: '45', currency: 'USD' }), null, '45 F exactly is accepted');
  assert.deepEqual(receiveBlock({ temp: '46', currency: 'USD' }), { code: 'too_warm', words: 'Over 45 F: turn the delivery away. Nothing is booked.' }, '46 F is turned away (7.8 C passed the old check)');
  assert.equal(receiveBlock({ temp: '0', currency: 'USD' }), null, 'frozen');
  assert.deepEqual(receiveBlock({ temp: '', currency: 'USD' }), { code: 'no_temp', words: 'Type the temperature, or check the Dry goods box.' });
  assert.equal(receiveBlock({ temp: '', dry: true, currency: 'USD' }), null, 'Dry goods');
  assert.deepEqual(receiveTempCheck('46', false, 'USD'), { known: true, tooWarm: true });
  assert.deepEqual(receiveTempCheck('38', false, 'USD'), { known: true, tooWarm: false });
  assert.deepEqual(receiveTempCheck('38', false, 'GBP'), { known: true, tooWarm: true }, 'a UK site reads C');
  assert.equal(tooWarmHint('USD'), 'Over 45 F: turn it away.');
  assert.equal(tooWarmHint('GBP'), 'Over 8 C: turn it away.');
  // the panel reads its site's currency and shows the site's unit, never a fixed C
  const panel = code(read(PANEL));
  assert.match(panel, /const tempRule = receiveTempRule\(code\);/);
  assert.match(panel, /const t = receiveTempCheck\(temp, dry, code\);/);
  assert.match(panel, /<Field label=\{tempRule\.label\} hint=\{t\.tooWarm \? tooWarmHint\(code\) : null\}/);
  assert.doesNotMatch(panel, /Temperature \(C\)|ACCEPT_MAX_C|tempCheck\(/, 'no fixed C left in the panel');
});

test('a packs or price box that is not a number stops Finish, in words; a comma is read as a point by the box', () => {
  const lines = [{ id: 'a', description: 'Milk' }, { id: 'b', description: 'Flour' }];
  assert.equal(badNumberWords(lines, { a: { qty: '2.5', price: '4' }, b: { qty: '', price: '' } }), null, 'an empty box is 0 packs, or the order\'s price');
  assert.equal(badNumberWords(lines, { a: { qty: '2,5', price: '4' } }), 'Milk: type the packs that came as a number, 0 or more.');
  assert.equal(badNumberWords(lines, { a: { qty: '-1', price: '4' } }), 'Milk: type the packs that came as a number, 0 or more.');
  assert.equal(badNumberWords(lines, { a: { qty: '3', price: '£5.20' } }), 'Milk: type the price a pack as a number, 0 or more.');
  assert.equal(badNumberWords(lines, { b: { qty: '.', price: '9' } }), 'Flour: type the packs that came as a number, 0 or more.');
  assert.deepEqual(receiveBlock({ temp: '3', lines, got: { a: { qty: '2,5', price: '4' } } }), { code: 'bad_number', words: 'Milk: type the packs that came as a number, 0 or more.' });
  assert.equal(receiveBlock({ temp: '3', lines, got: { a: { qty: '2', price: '4' } } }), null);
  // receivePurchaseOrder's own check: text that is not a number never books 0 packs or no price
  assert.deepEqual(receiptsOf(lines, { a: { qty: '2,5', price: '£5.20' } }).map((r) => [r.qtyPacks, r.unitPrice]).flat().map(Number.isNaN), [true, true, false, false]);
  assert.match(receiptProblem(receiptsOf(lines, { a: { qty: '2,5', price: '4' } })), /^A received quantity is not a number of 0 or more\. Nothing was received\.$/);
  assert.match(receiptProblem(receiptsOf(lines, { a: { qty: '2', price: '£5.20' } })), /^A price is not a number of 0 or more\. Nothing was received\.$/);
  assert.equal(receiptProblem(receiptsOf(lines, { a: { qty: '2', price: '' } })), null);
  assert.equal(receiptProblem(null), null);
  const lib = code(read('lib/stock/purchasing.js'));
  const body = lib.slice(lib.indexOf('export const receivePurchaseOrder'), lib.indexOf('export const createOrdersFromBasket'));
  assert.ok(body.indexOf('receiptProblem(receipts)') > 0 && body.indexOf('receiptProblem(receipts)') < body.indexOf("supabase.from('po_lines')"), 'refused before anything is read or written');
  // the panel's boxes: NumberField (digits and one point; a comma is a point), as the old Orders panel had
  const panel = code(read(PANEL));
  assert.match(panel, /^import NumberField from '\.\.\/\.\.\/\.\.\/components\/NumberField';$/m);
  assert.match(panel, /<NumberField width=\{104\} unit="packs" value=\{got\[l\.id\]\?\.qty \?\? ''\}/);
  assert.match(panel, /<NumberField width=\{112\} unit="a pack" value=\{got\[l\.id\]\?\.price \?\? ''\}/);
  assert.match(panel, /<NumberField allowNegative width=\{100\} unit=\{tempRule\.unit\}/, 'a frozen delivery is below 0');
  assert.doesNotMatch(panel, /<input inputMode="decimal"/, 'no raw number box left');
});

test('Not coming: asked once a line, read again when the panel opens, and its packs stay off the balance order', () => {
  const lines = [
    { id: 'a', inventory_item_id: 'milk', description: 'Milk', qty_packs: 3 },
    { id: 'b', inventory_item_id: 'flour', description: 'Flour', qty_packs: 2 },
    { id: 'c', inventory_item_id: null, description: 'Napkins', qty_packs: 5 },
  ];
  const asked = askedByLine(lines, [
    { reason: 'not_coming', stock_credit_request_lines: [{ inventory_item_id: 'milk', description: 'Milk', qty: 1 }] },
    { reason: 'not_coming', lines: [{ inventory_item_id: 'milk', description: 'Milk', qty: 1 }, { description: 'napkins ', qty: 2 }] },
    { reason: 'overcharge', lines: [{ inventory_item_id: 'flour', qty: 9 }] },
    { reason: 'not_coming', lines: [{ inventory_item_id: 'eggs', description: 'Eggs', qty: 4 }, { inventory_item_id: 'flour', qty: 0 }] },
  ]);
  assert.deepEqual(asked, { a: 2, c: 2 }, 'by stock item, else by description; other reasons and unknown items left out');
  assert.deepEqual(askedByLine(null, null), {});
  // 1 of 3 milk came: 2 short, both asked already, so no more to ask
  assert.equal(notComingLeft(lines[0], { qty: '1' }, 0), 2);
  assert.equal(notComingLeft(lines[0], { qty: '1' }, 2), 0, 'the button goes once the packs are asked');
  assert.equal(notComingLeft(lines[0], { qty: '0' }, 2), 1, 'counted down further: only the new shortfall can be asked');
  assert.equal(notComingOf(lines[0], { qty: '1' }, 2), 2);
  assert.equal(notComingOf(lines[0], { qty: '2' }, 2), 1, 'never more than the line is short');
  assert.equal(notComingOf(lines[0], { qty: '3' }, 2), 0);
  assert.equal(balancePacks(3, 1, 2), 0);
  assert.equal(balancePacks(3, 0, 2), 1);
  assert.equal(balancePacks(3, 1, 0), 2);
  assert.equal(balancePacks(3, 4, 0), 0);
  assert.equal(balancePacks(3, 1, 9), 0, 'never below 0');
  assert.deepEqual(receiptsOf(lines.slice(0, 2), { a: { qty: '1', price: '4' }, b: { qty: '1', price: '9' } }, asked), [
    { lineId: 'a', qtyPacks: 1, unitPrice: 4, notComingPacks: 2 },
    { lineId: 'b', qtyPacks: 1, unitPrice: 9 },
  ]);
  assert.equal(receivedWords({ shortedCount: 0, notComingCount: 1 }), 'Received into stock. The packs not coming are on a credit request, not on order.');
  assert.equal(receivedWords({ shortedCount: 1, notComingCount: 1 }), 'Received. 1 short line moved to a balance order. The packs not coming are on a credit request, not on order.');
  // the panel: the packs asked on this order are read when it opens, a second tap does nothing, and the
  // line says what was asked in place of the button
  const panel = code(read(PANEL));
  assert.match(panel, /supabase\.from\('stock_credit_requests'\)\.select\('reason, stock_credit_request_lines\(inventory_item_id, description, qty\)'\)/);
  assert.match(panel, /\.eq\('location_id', loc\)\.eq\('po_id', po\.po_id\)\.eq\('reason', 'not_coming'\)/);
  assert.match(panel, /if \(on && !cr\.error\) setAsked\(askedByLine\(r\.data, cr\.data\)\);/);
  assert.match(panel, /const qty = notComingLeft\(l, got\[l\.id\], asked\[l\.id\]\);\n\s+if \(!\(qty > 0\) \|\| raising\.current\.has\(l\.id\)\) return;/);
  assert.match(panel, /setAsked\(\(a\) => \(\{ \.\.\.a, \[l\.id\]: \(Number\(a\[l\.id\]\) \|\| 0\) \+ qty \}\)\);/);
  assert.match(panel, /\{left > 0 && <Btn small disabled=\{busy\} onClick=\{\(\) => notComing\(l\)\}>Not coming<\/Btn>\}/);
  assert.match(panel, /Credit asked for \{packsWords\(gone\)\}/);
  assert.match(panel, /receiptsOf\(lines, got, asked\)/);
  // and receivePurchaseOrder keeps those packs off the balance order
  const lib = code(read('lib/stock/purchasing.js'));
  assert.match(lib, /const toCome = balancePacks\(ordered, accepted, gone\);\n\s+if \(toCome > 0\) \{/);
  assert.match(lib, /description: l\.description, qtyPacks: toCome,/);
});

test('lineMarks: a short line and a changed price are marked; a blank price is not a change', () => {
  const line = { qty_packs: 5, unit_price: 12 };
  assert.deepEqual(lineMarks(line, { qty: '5', price: '12' }), { short: 0, priceChanged: false });
  assert.deepEqual(lineMarks(line, { qty: '3', price: '12.00' }), { short: 2, priceChanged: false });
  assert.deepEqual(lineMarks(line, { qty: '7', price: '13' }), { short: 0, priceChanged: true });
  assert.deepEqual(lineMarks(line, { qty: '', price: '' }), { short: 5, priceChanged: false });
  assert.deepEqual(lineMarks(line, undefined), { short: 5, priceChanged: false });
});

test('receiptsOf and receivedWords: one receipt a line; the toast says what moved to a balance order', () => {
  const lines = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  assert.deepEqual(receiptsOf(lines, { a: { qty: '4', price: '12.5' }, b: { qty: '', price: '' } }), [
    { lineId: 'a', qtyPacks: 4, unitPrice: 12.5 },
    { lineId: 'b', qtyPacks: 0, unitPrice: null },
    { lineId: 'c', qtyPacks: 0, unitPrice: null },
  ]);
  assert.equal(receivedWords({ shortedCount: 0 }), 'Received into stock.');
  assert.equal(receivedWords(null), 'Received into stock.');
  assert.equal(receivedWords({ shortedCount: 1 }), 'Received. 1 short line moved to a balance order.');
  assert.equal(receivedWords({ shortedCount: 3 }), 'Received. 3 short lines moved to a balance order.');
});

test('the rules in words: plain, no dash, never "till"', () => {
  assert.deepEqual(RECEIVE_RULES.map((r) => r.id), [
    'count_and_price', 'marks', 'lands_in', 'temperature', 'save_for_later', 'not_coming', 'add_a_line', 'photo', 'kitchen', 'balance_order', 'booked_once', 'closed_order', 'booked_no_temp', 'numbers', 'no_order',
  ]);
  for (const w of [...RECEIVE_RULES.map((r) => r.words), RECEIVE_INTRO, LANDS_IN_HINT, OWN_AREA_WORDS, BOOKED_LINE_WORDS, HELD_LINE_WORDS, BOOKED_ORDER_WORDS, RETRY_LOCKED_WORDS,
    ...['RECEIVED', 'CANCELLED', 'DRAFT', 'X'].map(orderClosedWords), ...['RECEIVED', 'CANCELLED', 'DRAFT', 'X'].map(orderClosedPanelWords), BOOKED_NO_TEMP_WORDS, receivedWords({ shortedCount: 1, keptBooked: ['Milk'], keptHeld: ['Flour'] }), receivedWords({ shortedCount: 2, notComingCount: 1 }), receiveBlock({ temp: '9' }).words,
    receiveBlock({ temp: '50', currency: 'USD' }).words, tooWarmHint('USD'), badNumberWords([{ id: 'a', description: 'Milk' }], { a: { qty: 'x' } }), receiptProblem([{ unitPrice: 'x' }])]) {
    assert.doesNotMatch(w, /[\u2013\u2014]|\btill\b/i, w);
  }
  assert.ok(Object.isFrozen(RECEIVE_RULES) && RECEIVE_RULES.every((r) => Object.isFrozen(r)));
});

// ── one way: both screens open the same panel, nothing else receives ────────────────────────────────

test('nothing in Back Office receives a delivery but the receive panel', () => {
  const backOffice = path.join(SRC, 'backoffice');
  for (const fn of ['receivePurchaseOrder(', 'savePartReceive(']) {
    const callers = walk(backOffice).filter((f) => code(fs.readFileSync(f, 'utf8')).includes(fn)).map((f) => path.relative(SRC, f));
    assert.deepEqual(callers, [PANEL], `${fn} is called only by the receive panel`);
  }
});

test('Deliveries and Orders open the receive panel with the same props: no screen switches a rule on or off', () => {
  const props = {};
  for (const [name, rel] of Object.entries(SCREENS)) {
    const src = read(rel);
    assert.match(src, /^import ReceivePanel from '\.\/ReceivePanel';$/m, `${name}: the one panel`);
    const tags = tagProps(code(src), 'ReceivePanel');
    assert.equal(tags.length, 1, `${name}: opens the panel in one place`);
    props[name] = tags[0].slice().sort();
  }
  assert.deepEqual(props.deliveries, ['onClose', 'onDone', 'po']);
  assert.deepEqual(props.orders, props.deliveries, 'Orders passes exactly what Deliveries passes');
  assert.deepEqual(props.ordersCompany, props.deliveries, 'the company Orders list too');
  // and the panel takes nothing else: no prop can switch a rule for one screen
  assert.match(read(PANEL), /^export default function ReceivePanel\(\{ po, onDone, onClose \}\) \{$/m);
  // the helper itself, on a made up text
  assert.deepEqual(tagProps('<ReceivePanel po={x} onDone={() => { a(); }} pickArea={one} />', 'ReceivePanel'), [['po', 'onDone', 'pickArea']]);
});

test('the panel is the same for one site and many sites: it never asks which kind of company this is', () => {
  const src = code(read(PANEL));
  assert.doesNotMatch(src, /useStockScope|\bmulti\b|oneSite|pickArea/);
});

test('Orders has no receive of its own any more: Accept delivery opens the panel', () => {
  const src = code(read(SCREENS.orders));
  assert.doesNotMatch(src, /acceptIntoStock|Accept into stock|setLandArea|landArea|fetchAreas|areasReady|supplierIsInternal|KITCHEN_RECEIVE_WORDS/);
  assert.match(src, /<PrimaryBtn onClick=\{openReceive\} disabled=\{busy\}>Accept delivery…<\/PrimaryBtn>/);
  assert.match(src, /setReceiving\(\{ po_id: draft\.id, location_id: locId, reference: draft\.reference \|\| '', supplier_name: supName\(draft\.supplierId\), site_name: sc\.siteName\?\.\(locId\) \|\| '' \}\);/);
  // a photo kept from the panel shows on the order at once; a booked delivery reloads the order
  assert.match(src, /refreshInvoices\(poId\);/);
  assert.match(src, /if \(booked && poId\) reload\(poId\);/);
  // Deliveries passes the board row, which says whether it is a kitchen order; Orders leaves it to the panel
  assert.match(code(read(PANEL)), /if \(po\.internal == null && sid\) supplierIsInternal\(sid\)/);
});

// One pin a rule: where the panel (or, for no_order, both screens) does it. A rule added to RECEIVE_RULES
// with no pin here fails, and so does a pin that no longer matches.
const PINS = {
  count_and_price: [/setGot\(receiveSeed\(r\.data, booked\.packs, booked\.prices\)\);/, /ariaLabel=\{`Received packs, \$\{l\.description\}`\}/, /ariaLabel=\{`Price a pack \$\{tw\.exTax\}, \$\{l\.description\}`\}/, /receiptsOf\(lines, got, asked\)/],
  marks: [/const marks = \(l\) => lineMarks\(l, got\[l\.id\]\);/, /\{packsWords\(m\.short\)\} short/, /m\.priceChanged && <div[^>]*>Was \{moneyWords\(l\.unit_price, symbol\)\}/],
  lands_in: [/<Field label="Lands in" hint=\{LANDS_IN_HINT\}/, /setLandArea\(landingChoice\(list\)\.initial\);/, /\{ areaId: areaIdOf\(landArea\) \}/, /const ready = await areasReady\(loc\)/],
  temperature: [/const block = receiveBlock\(\{ internal, temp, dry, currency: code, lines, got, booked: noTemp \}\);/, /const tempRule = receiveTempRule\(code\);/, /if \(block\) \{ setError\(new Error\(block\.words\)\); return; \}/, /Dry goods \(no temperature\)/, /const warmStop = t\.tooWarm && !noTemp;/, /disabled=\{busy \|\| !lines\?\.length \|\| warmStop( \|\| closed)?\}/],
  save_for_later: [/await savePartReceive\(po\.po_id, /, /Saved for later\. Nothing is in stock until you press Finish\./],
  not_coming: [/stockApi\.saveCreditRequest\(\{ location_id: loc, supplier_id: supplierId, po_id: po\.po_id, reason: 'not_coming'/, />Not coming<\/Btn>/, /setAsked\(askedByLine\(r\.data, cr\.data\)\);/, /Credit asked for \{packsWords\(gone\)\}/],
  add_a_line: [/<Btn small disabled=\{!!retry \|\| anyBooked \|\| closed\} onClick=\{openAdd\}>Add a line<\/Btn>/, /\{SUBSTITUTE_NOTICE\}/, /i\.kind !== 'MADE'/],
  photo: [/await attachInvoiceToPO\(po\.po_id, file, \{ supplierId \}, loc\);/, /reportSave\('purchase invoice', e\);/, /keepPhoto\(f\);/, /Photo of the note kept on the order\./],
  kitchen: [/if \(block\?\.code === 'kitchen'\) \{ showToast\?\.\(KITCHEN_RECEIVE_WORDS, 'error'\); return; \}/, /\{internal && <div[^>]*><Notice tone="warn">\{KITCHEN_RECEIVE_WORDS\}<\/Notice>/],
  balance_order: [/showToast\?\.\(receivedWords\(data\), receivedTone\(data\), receivedTone\(data\) === 'warning' \? 12000 : undefined\);/, /\{RECEIVE_INTRO\}/, /reportSave\('goods receipt', e\);/],
  booked_once: [/const booked = r\.error \? \{ packs: \{\}, prices: \{\} \} : await bookedOnOrder\(po\.po_id, loc, r\.data \|\| \[\]\);/, /const fixed = \(id\) => !!retry \|\| !!got\[id\]\?\.booked;/,
    /disabled=\{fixed\(l\.id\)\}/, /const receipts = retry \|\| receiptsOf\(lines, got, asked\);/, /if \(e\) \{ if \(e\.stockBooked\) setRetry\(receipts\); setError\(e\); return; \}/,
    /\{got\[l\.id\]\?\.held \? HELD_LINE_WORDS : BOOKED_LINE_WORDS\}/, /\{RETRY_LOCKED_WORDS\}/, /\{BOOKED_ORDER_WORDS\}/, /<Btn disabled=\{busy \|\| !!retry \|\| anyBooked \|\| closed\} onClick=\{saveLater\}>Save for later<\/Btn>/],
  closed_order: [/\.select\('supplier_id, status'\)/, /setStatus\(head\.data\?\.status \|\| null\);/, /const closed = status != null && !canReceiveStatus\(status\);/,
    /\{closed \? <Notice tone="warn">\{orderClosedPanelWords\(status\)\}<\/Notice> :/, /disabled=\{busy \|\| !lines\?\.length \|\| warmStop \|\| closed\}/],
  booked_no_temp: [/const noTemp = anyBooked \|\| !!retry;/, /\{noTemp \? <div[^>]*>\{BOOKED_NO_TEMP_WORDS\}<\/div> : \(/],
  numbers: [/<NumberField width=\{104\} unit="packs"/, /<NumberField width=\{112\} unit="a pack"/, /<NumberField allowNegative width=\{100\}/],
};
const SCREEN_PINS = {
  no_order: [/^import ReceiveNoOrder from '\.\/ReceiveNoOrder';$/m, /<ReceiveNoOrder \/>/],
};

test('every rule is in the panel (Receive with no order and Shop buy on both screens), and every rule is pinned', () => {
  assert.deepEqual([...Object.keys(PINS), ...Object.keys(SCREEN_PINS)].sort(), RECEIVE_RULES.map((r) => r.id).sort(), 'one pin a rule');
  const panel = read(PANEL);
  for (const [id, res] of Object.entries(PINS)) for (const re of res) assert.match(panel, re, `${id}: ${re}`);
  for (const [id, res] of Object.entries(SCREEN_PINS)) {
    for (const [name, rel] of Object.entries(SCREENS)) for (const re of res) assert.match(read(rel), re, `${id} on ${name}: ${re}`);
  }
  const noOrder = read('backoffice/sections/purchasing/ReceiveNoOrder.jsx');
  assert.match(noOrder, /const toScan = \(\) => sc\.go\?\.\('invoices', \{ open: \{ tab: 'scan' \} \}\);/);
  assert.match(noOrder, /<Btn onClick=\{toScan\}>Receive with no order<\/Btn>/);
  assert.match(noOrder, /<Btn onClick=\{toScan\}>Shop buy<\/Btn>/);
  // Deliveries keeps its own copy no more
  assert.doesNotMatch(code(read(SCREENS.deliveries)), /Receive with no order|Shop buy/);
});

test('words a person reads in the panel: no dash, never "till", the tax words of the site', () => {
  for (const rel of [PANEL, 'backoffice/sections/purchasing/ReceiveNoOrder.jsx']) {
    const src = read(rel);
    assert.doesNotMatch(src.slice(src.indexOf('export default')), /[\u2013\u2014]|\btill\b/i, rel);
  }
  const panel = code(read(PANEL));
  assert.doesNotMatch(panel, /\bVAT\b/, 'the site\'s tax word (tw.exTax), never VAT at a US site');
  assert.match(panel, /<Th right>Received \(packs\)<\/Th><Th right>Price a pack<\/Th>/, 'the unit beside the number');
});
