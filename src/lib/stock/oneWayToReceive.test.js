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
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  RECEIVE_RULES, RECEIVE_INTRO, LANDS_IN_HINT, OWN_AREA_WORDS,
  receiveSeed, landingChoice, areaIdOf, receiveBlock, lineMarks, receiptsOf, receivedWords,
} from './receiveRules.js';
import { ACCEPT_MAX_C } from './purchasingWords.js';

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');
const PANEL = 'backoffice/sections/purchasing/ReceivePanel.jsx';
// the screens a person receives from, one site and many sites
const SCREENS = {
  deliveries: 'backoffice/sections/purchasing/StockDeliveries.jsx', // Purchasing > Deliveries, every company
  orders: 'backoffice/sections/purchasing/PurchaseOrdersSite.jsx', // Purchasing > Orders, a one site company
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

test('receiveSeed: what was saved for later, else what is still to come; the order\'s price', () => {
  assert.deepEqual(receiveSeed([
    { id: 'a', qty_packs: 4, qty_received: 0, unit_price: 12.5 },
    { id: 'b', qty_packs: 6, qty_received: 2, unit_price: 3 },
    { id: 'c', qty_packs: 5, qty_received: 0, qty_draft: 3, unit_price: 1 },
    { id: 'd', qty_packs: 2, qty_received: 3, unit_price: null },
    { id: 'e', qty_packs: 2, qty_received: 0, qty_draft: 0, unit_price: 0 },
  ]), {
    a: { qty: '4', price: '12.5' }, b: { qty: '4', price: '3' }, c: { qty: '3', price: '1' }, d: { qty: '0', price: '' }, e: { qty: '0', price: '0' },
  });
  assert.deepEqual(receiveSeed(null), {});
  assert.deepEqual(receiveSeed([null, { qty_packs: 1 }]), {}, 'a row with no id is left out');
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
  assert.deepEqual(receiveBlock({ temp: '' }), { code: 'no_temp', words: 'Type the temperature, or tick Dry goods.' });
  assert.deepEqual(receiveBlock({ temp: 'warm' }), { code: 'no_temp', words: 'Type the temperature, or tick Dry goods.' });
  assert.deepEqual(receiveBlock({ temp: '8.1' }), { code: 'too_warm', words: 'Over 8 C: turn the delivery away. Nothing is booked.' });
  assert.equal(receiveBlock({ temp: '8' }), null, '8 C exactly is accepted');
  assert.equal(receiveBlock({ temp: '-18' }), null, 'frozen');
  assert.equal(receiveBlock({ temp: '', dry: true }), null, 'Dry goods');
  assert.equal(receiveBlock({ temp: '30', dry: true }), null, 'Dry goods ignores the box');
  assert.deepEqual(receiveBlock(), receiveBlock({}), 'no input is no temperature');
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
    'count_and_price', 'marks', 'lands_in', 'temperature', 'save_for_later', 'not_coming', 'add_a_line', 'photo', 'kitchen', 'balance_order', 'no_order',
  ]);
  for (const w of [...RECEIVE_RULES.map((r) => r.words), RECEIVE_INTRO, LANDS_IN_HINT, OWN_AREA_WORDS, receivedWords({ shortedCount: 2 }), receiveBlock({ temp: '9' }).words]) {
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
  count_and_price: [/setGot\(receiveSeed\(r\.data\)\);/, /aria-label=\{`Received packs, \$\{l\.description\}`\}/, /aria-label=\{`Price a pack \$\{tw\.exTax\}, \$\{l\.description\}`\}/, /receiptsOf\(lines, got\)/],
  marks: [/const marks = \(l\) => lineMarks\(l, got\[l\.id\]\);/, /\{packsWords\(m\.short\)\} short/, /m\.priceChanged && <div[^>]*>Was \{moneyWords\(l\.unit_price, symbol\)\}/],
  lands_in: [/<Field label="Lands in" hint=\{LANDS_IN_HINT\}/, /setLandArea\(landingChoice\(list\)\.initial\);/, /\{ areaId: areaIdOf\(landArea\) \}/, /const ready = await areasReady\(loc\)/],
  temperature: [/const block = receiveBlock\(\{ internal, temp, dry \}\);/, /if \(block\) \{ setError\(new Error\(block\.words\)\); return; \}/, /Dry goods \(no temperature\)/, /disabled=\{busy \|\| !lines\?\.length \|\| t\.tooWarm\}/],
  save_for_later: [/await savePartReceive\(po\.po_id, /, /Saved for later\. Nothing is in stock until you press Finish\./],
  not_coming: [/stockApi\.saveCreditRequest\(\{ location_id: loc, supplier_id: supplierId, po_id: po\.po_id, reason: 'not_coming'/, />Not coming<\/Btn>/],
  add_a_line: [/<Btn small onClick=\{openAdd\}>Add a line<\/Btn>/, /\{SUBSTITUTE_NOTICE\}/, /i\.kind !== 'MADE'/],
  photo: [/await attachInvoiceToPO\(po\.po_id, file, \{ supplierId \}, loc\);/, /reportSave\('purchase invoice', e\);/, /keepPhoto\(f\);/, /Photo of the note kept on the order\./],
  kitchen: [/if \(block\?\.code === 'kitchen'\) \{ showToast\?\.\(KITCHEN_RECEIVE_WORDS, 'error'\); return; \}/, /\{internal && <div[^>]*><Notice tone="warn">\{KITCHEN_RECEIVE_WORDS\}<\/Notice>/],
  balance_order: [/showToast\?\.\(receivedWords\(data\), 'success'\);/, /\{RECEIVE_INTRO\}/, /reportSave\('goods receipt', e\);/],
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
