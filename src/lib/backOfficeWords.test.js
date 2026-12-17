// 5.12.314, US words release 4: the rest of Back Office. The lists that are written once and drawn in many
// places read the venue's own words when they are drawn, and a UK venue reads exactly what it always did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTabCurrency } from './currency.js';
import { planWords, fieldWord } from './msm/msmWords.js';
import { parse } from '@babel/parser';
import { lineWords } from '../../supabase/functions/_shared/msmPlan.js';
import { ORDER_TYPE_LABELS } from './stock/costing.js';
import { TRANSFER_STATUS_WORDS, TRANSFER_FILTERS } from './stock/transferRules.js';
import { ORDER_STATUS_WORDS, approvalPill, budgetWords } from './stock/purchasingWords.js';
import { puckField } from '../surfaces/website/blocks/puckFields.js';
import { BLOCK_SCHEMAS } from '../surfaces/website/blocks/schema.js';
import { serviceNoteText } from './printMenu.js';
import { noTaxRatesAlert } from './venueTaxRates.js';
import { adjustErrorText } from './stampAdjust.js';
import { errorWords } from './ezcaterSettings.js';

const at = (code, fn) => { setTabCurrency(code); try { return fn(); } finally { setTabCurrency(null); } };
const both = (fn) => [at('GBP', fn), at('USD', fn)];

test('lists loaded before the venue is known still follow it, both ways', () => {
  assert.deepEqual(both(() => ORDER_TYPE_LABELS.takeaway), ['Takeaway', 'To go']);
  assert.deepEqual(both(() => ORDER_TYPE_LABELS.collection), ['Collection', 'Pickup']);
  assert.deepEqual(both(() => TRANSFER_STATUS_WORDS.CANCELLED), ['Cancelled', 'Canceled']);
  assert.deepEqual(both(() => TRANSFER_FILTERS.find((f) => f.id === 'cancelled').label), ['Cancelled', 'Canceled']);
  assert.deepEqual(both(() => ORDER_STATUS_WORDS.CANCELLED), ['Cancelled', 'Canceled']);
  assert.deepEqual(both(() => approvalPill('cancelled').text ?? approvalPill('cancelled').label), ['Cancelled', 'Canceled']);
  assert.deepEqual(both(() => budgetWords({ budget: 100, spent: 10 }, 0, '$').right), ['$10 spent + $0 basket of $100', '$10 spent + $0 cart of $100']);
  assert.deepEqual(both(() => fieldWord('color')), ['colour', 'color']);
});

test('the printed service note follows the venue, not the tab, and a note the venue wrote is kept', () => {
  const uk = serviceNoteText(null, 'GBP');
  assert.match(uk, /added to your bill;/);
  assert.equal(at('USD', () => serviceNoteText(null, 'GBP')), uk, 'another tab on a US venue changes nothing: this text is saved');
  assert.match(serviceNoteText(null, 'USD'), /added to your check;/);
  assert.match(serviceNoteText(uk, 'USD'), /added to your check;/, 'the starting note saved before 5.12.314');
  assert.equal(serviceNoteText('Our bill, our words', 'USD'), 'Our bill, our words');
  assert.equal(serviceNoteText('', 'GBP'), '', 'cleared by the venue stays cleared');
});

test('a publish message: our own words change, a name somebody typed never does', () => {
  const us = (t) => at('USD', () => planWords(t));
  assert.equal(us('This site has its own Collection VAT on "Takeaway box", so the group Takeaway VAT will not reach it there.'), 'This site has its own Pickup tax on "Takeaway box", so the group To go tax will not reach it there.');
  assert.equal(us('Takeaway cup (takeaway): now 3.10 (was the Standard price)'), 'Takeaway cup (to go): now 3.10 (was the Standard price)');
  assert.equal(us('Collection box: Takeaway VAT becomes another rate'), 'Collection box: To go tax becomes another rate');
  assert.equal(us('Latte: VAT for takeaway was changed at the venue, it was keeping its own'), 'Latte: tax for to go was changed at the venue, it was keeping its own');
  assert.equal(us('Latte: VAT rate becomes Zero'), 'Latte: tax rate becomes Zero');
  assert.equal(us('Category Colour wall: colour change'), 'Category Colour wall: color change');
  // names, with and without quotes round them (the independent review, 16 Dec 2026)
  for (const name of ['New category: Fall Collection', 'New menu at this site: Collection', 'X: moves to Fall Collection', 'Colour: renamed to Takeaway extras', 'Colour: Takeaway cup added (0.10)',
    "X: taken off the Takeaway menu", 'Meal: Takeaway box: 3.00 to 3.20', '"12" Takeaway pizza" stays on 2 of this site\'s own products (not in the Multi site menu): Takeaway cup, Colour tea.', 'Collection Street was not changed', 'VAT cake: turned off', 'Takeaway VAT box: 3.00 to 3.20', 'X: renamed to VAT colour changes', 'VAT cake: photo changes']) assert.equal(us(name), name);
  for (const line of ['Takeaway cup (takeaway): now 3.10', 'Latte: VAT rate becomes Zero', 'Category Tea: colour change']) assert.equal(at('GBP', () => planWords(line)), line);
});

test('every phrase the publish planner can say is in US words once drawn', () => {
  // The planner's own templates, every slot filled with a plain name and every order type with Takeaway.
  const said = [];
  for (const f of ['msmPlan', 'msmDiff', 'msmModel', 'msmTax']) {
    const ast = parse(readFileSync(new URL(`../../supabase/functions/_shared/${f}.js`, import.meta.url), 'utf8'), { sourceType: 'module' });
    const go = (n) => {
      if (!n || typeof n !== 'object') return;
      if (Array.isArray(n)) { n.forEach(go); return; }
      if (n.type === 'TemplateLiteral') said.push(n.quasis.map((q, i) => q.value.cooked + (i < n.expressions.length ? (/TAX_KEY_LABEL/.test(JSON.stringify(n.expressions[i])) ? 'Takeaway' : 'Zed') : '')).join(''));
      if (n.type === 'StringLiteral' && / /.test(n.value) && !/^eat in$/i.test(n.value)) said.push(n.value);   // a label alone: read in its phrases below
      for (const k in n) if (!/^(loc|extra|leadingComments|trailingComments|innerComments|start|end)$/.test(k)) go(n[k]);
    };
    go(ast.program);
  }
  for (const key of ['dineIn', 'takeaway', 'collection']) for (const [a, b] of [[null, 3], [3, null], [2, 3]]) said.push(lineWords({ table: 'items', column: `pricing.${key}`, before: a, after: b, id: 'i' }, { i: 'Latte' }));
  for (const after of [undefined, null, 'r']) said.push(lineWords({ table: 'items', column: 'tax_overrides.takeaway', after, id: 'i' }, { i: 'Latte', r: 'Zero' }));
  said.push(lineWords({ table: 'categories', column: 'color', id: 'c' }, { c: 'Tea' }));
  const left = said.map((t) => at('USD', () => planWords(t))).filter((t) => /\b(VAT|takeaway|eat in|collection|colour)\b/i.test(t) && !/^tax_overrides keys other than|^Zed: Takeaway VAT Zed$/.test(t));   // the second is one template with its slot empty: its three real lines are above
  assert.deepEqual(left, []);
  assert.ok(said.length > 150, 'the planner was read');
});

test('the order types a block offers read the venue\'s way and save the same', () => {
  const pick = Object.values(BLOCK_SCHEMAS.LiveMenu.props).find((f) => f.type === 'enum' && f.options.includes('collection'));
  const opts = at('USD', () => puckField(pick).options);
  assert.deepEqual(opts.filter((o) => o.value === 'collection').map((o) => o.label), ['pickup']);
});

test('website block labels: the venue\'s words on screen, the schema itself untouched', () => {
  const bg = BLOCK_SCHEMAS.Hero.props.bg_color;
  assert.deepEqual(both(() => puckField(bg).label), ['Background colour', 'Background color']);
  assert.deepEqual(both(() => puckField(BLOCK_SCHEMAS.OrderBar.props.collection).label), ['Collection', 'Pickup']);
  assert.equal(bg.label, 'Background colour');
});

test('answers from the server read the venue\'s way', () => {
  const j = { error: 'That stamp card programme could not be found.', code: 'not_found' };
  assert.deepEqual(both(() => adjustErrorText(404, j)), [j.error, 'That stamp card program could not be found.']);
  const e = { message: 'this organisation is already connected to ezCater. Disconnect it first.' };
  assert.deepEqual(both(() => errorWords(e)), [e.message, 'this organization is already connected to ezCater. Disconnect it first.']);
  assert.match(noTaxRatesAlert({ trusted: true, currency: 'USD' }).body, /open Tax and set up/);
  assert.match(noTaxRatesAlert({ trusted: true, currency: 'EUR' }).body, /open Tax & VAT and set up/);
});

test('a saved value is never handed to the word list', () => {
  const src = (f) => readFileSync(new URL(`../backoffice/sections/${f}`, import.meta.url), 'utf8');
  assert.match(src('purchasing/orderActions.js'), /setPOStatus\(poId, 'CANCELLED', locationId\)/); // 5.12.318: the one cancel of every Orders screen
  assert.match(src('UberDirect.jsx'), /<option value="subsidise">/);
  assert.match(src('CateringSettings.jsx'), /takeout_dining_option: 'collection'/);
});
