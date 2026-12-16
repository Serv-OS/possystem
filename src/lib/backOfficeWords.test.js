// 5.12.314, US words release 4: the rest of Back Office. The lists that are written once and drawn in many
// places read the venue's own words when they are drawn, and a UK venue reads exactly what it always did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTabCurrency } from './currency.js';
import { planWords, planLine, fieldWord } from './msm/msmWords.js';
import { ukWordsIn } from './ukWordScan.js';
import { ORDER_TYPE_LABELS } from './stock/costing.js';
import { TRANSFER_STATUS_WORDS, TRANSFER_FILTERS } from './stock/transferRules.js';
import { ORDER_STATUS_WORDS, approvalPill, budgetWords } from './stock/purchasingWords.js';
import { puckField } from '../surfaces/website/blocks/puckFields.js';
import { BLOCK_SCHEMAS } from '../surfaces/website/blocks/schema.js';
import { DEFAULT_PRINT_CONFIG } from './printMenu.js';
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
  assert.match(at('USD', () => DEFAULT_PRINT_CONFIG.serviceNote.text), /added to your check;/);
  assert.match(at('EUR', () => DEFAULT_PRINT_CONFIG.serviceNote.text), /added to your bill;/);
});

test('a publish message: the words change, a name somebody typed never does', () => {
  const uk = 'This site has its own Collection VAT on "Takeaway VAT box", so the group Takeaway VAT will not reach it there.';
  assert.equal(at('GBP', () => planWords(uk)), uk);
  assert.equal(at('USD', () => planWords(uk)), 'This site has its own Pickup tax on "Takeaway VAT box", so the group To go tax will not reach it there.');
  assert.equal(at('USD', () => planLine('Takeaway cup (takeaway): now 3.10 (was the Standard price)')), 'Takeaway cup (to go): now 3.10 (was the Standard price)');
  assert.equal(at('USD', () => planLine('Collection box: Takeaway VAT becomes another rate')), 'Collection box: To go tax becomes another rate');
  assert.equal(at('USD', () => planLine('Latte: VAT rate becomes Zero')), 'Latte: tax rate becomes Zero');
  for (const line of ['Takeaway cup (takeaway): now 3.10', 'Latte: VAT rate becomes Zero']) assert.equal(at('GBP', () => planLine(line)), line);
});

test('every UK word the publish planner can say is one planWords changes', () => {
  const said = new Set();
  for (const f of ['msmPlan', 'msmDiff', 'msmModel', 'msmTax']) {
    for (const h of ukWordsIn(readFileSync(new URL(`../../supabase/functions/_shared/${f}.js`, import.meta.url), 'utf8'))) said.add(h.word.toLowerCase());
  }
  said.delete('cancelled');   // a site row's status: siteRowWords changes it
  for (const w of said) assert.ok(/canceled|tax|dine in|to go|pickup|color/.test(at('USD', () => planWords(`x ${w === 'vat' ? 'VAT' : w} x`))), `planWords leaves "${w}" in UK words`);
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
  assert.match(src('purchasing/PurchaseOrdersSite.jsx'), /setPOStatus\(draft\.id, 'CANCELLED', locId\)/);
  assert.match(src('UberDirect.jsx'), /<option value="subsidise">/);
  assert.match(src('CateringSettings.jsx'), /takeout_dining_option: 'collection'/);
});
