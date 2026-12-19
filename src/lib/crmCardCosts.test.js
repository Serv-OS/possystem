// 19 Dec 2026: real card costs for CRM quotes, from Adyen's reports, under the signed
// FranPOS agreement (interchange + scheme fees + Adyen's fee at cost, then 0.10% + 2p).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cardCosts, crmCostKey, costParts, fitPctFixed, MIN_PAYMENTS } from '../../supabase/functions/_shared/crmCardCostsRules.js';

const fb = (ic, sc, mk, types = ['Settled']) => ({ 'settlement:X:1': { types, interchange_minor: ic, scheme_fees_minor: sc, markup_minor: mk, commission_minor: 0 } });
const buy = { percent: 0.1, fixedMinor: 5, fixedByCurrency: { GBP: 2, USD: 5, EUR: 5 } };

test('card types map to the CRM rate card keys', () => {
  assert.equal(crmCostKey('card_present_debit', 'pos'), 'cp_vm_debit');
  assert.equal(crmCostKey('card_present', 'pos'), 'cp_vm_credit');
  assert.equal(crmCostKey('card_not_present_debit', null), 'cnp_vm_debit');
  assert.equal(crmCostKey('card_not_present', 'online'), 'cnp_vm_credit');
  assert.equal(crmCostKey('amex', 'pos', 'amex'), 'cp_amex');
  assert.equal(crmCostKey('amex', null, 'amex_applepay'), 'cnp_amex');
  // business Visa and Mastercard sit in the amex tier but are not Amex
  assert.equal(crmCostKey('amex', 'pos', 'visa'), null);
  assert.equal(crmCostKey('amex', 'pos', 'mc'), null);
  assert.equal(crmCostKey('amex', 'pos', undefined), null);
  assert.equal(crmCostKey(null, 'pos'), null);
});

test('a payment with a refund in its report, or no report, says nothing about cost', () => {
  assert.equal(costParts(null), null);
  assert.equal(costParts(fb(1, 1, 1, ['Settled', 'Refunded'])), null);
  assert.deepEqual(costParts(fb(2, 1, 1)), { ic: 2, scheme: 1, adyen: 1 });
});

test('the fit finds percent plus fixed, and never a cost below zero', () => {
  // y = 0.2% of x + 1p exactly
  const s = { n: 0, x: 0, y: 0, xx: 0, xy: 0 };
  for (const x of [500, 1000, 2000, 4000]) { const y = x * 0.002 + 1; s.n++; s.x += x; s.y += y; s.xx += x * x; s.xy += x * y; }
  assert.deepEqual(fitPctFixed(s), { pct: 0.2, minor: 1 });
  // a negative fixed part refits as percent only
  const t = { n: 0, x: 0, y: 0, xx: 0, xy: 0 };
  for (const x of [500, 1000, 2000]) { const y = x * 0.001 - 0.3; t.n++; t.x += x; t.y += y; t.xx += x * x; t.xy += x * y; }
  const f = fitPctFixed(t);
  assert.equal(f.minor, 0); assert.ok(f.pct > 0 && f.pct < 0.1);
  // and keeps the real total: 90 days of UK debit, Adyen's own fee
  const real = fitPctFixed({ n: 47760, x: 34793826, y: 19405, xx: 35417886810, xy: 23932333 });
  assert.deepEqual(real, { pct: 0.056, minor: 0 });
});

test('costs per region and card type, FranPOS 2p in pounds and 5c in dollars, real only past the minimum', () => {
  const rows = [];
  for (let i = 0; i < MIN_PAYMENTS; i++) {
    const amt = 400 + (i % 10) * 100; // £4 to £13
    rows.push({ currency: 'GBP', rate_category: 'card_present_debit', channel: 'pos', amount_minor: amt, success: true,
      fee_breakdown: fb(amt * 0.002, amt * 0.0003 + 1, amt * 0.001) });
  }
  rows.push({ currency: 'USD', rate_category: 'card_present', channel: 'pos', amount_minor: 3500, success: true, fee_breakdown: fb(80, 7, 3) });
  rows.push({ currency: 'GBP', rate_category: 'card_present_debit', channel: 'pos', amount_minor: 900, merchant_reference: 'inv-1', success: true, fee_breakdown: fb(900, 0, 0) });
  const out = cardCosts(rows, buy);
  const d = out.UK.rows.cp_vm_debit;
  assert.equal(d.real, true); assert.equal(d.payments, MIN_PAYMENTS, 'a ServOS invoice payment is not a venue sale');
  assert.equal(d.ic_rate_pct, 0.2); assert.equal(d.ic_txn_minor, 0);
  assert.equal(d.scheme_rate_pct, 0.03); assert.equal(d.scheme_txn_minor, 1);
  assert.equal(d.adyen_rate_pct, 0.1);
  assert.equal(out.UK.franpos_txn_minor, 2); assert.equal(out.UK.franpos_rate_pct, 0.1);
  assert.equal(out.US.franpos_txn_minor, 5);
  assert.equal(out.US.rows.cp_vm_credit.real, false, 'one US payment is not enough to price from');
});

test('the CRM reaches it only through the shared secret path, and the FranPOS statement takes off Adyen cost', () => {
  const src = readFileSync(new URL('../../supabase/functions/payments-admin/index.ts', import.meta.url), 'utf8');
  assert.match(src, /if \(body\?\.action === 'crm_card_costs'\) return await crmCardCosts\(\);/);
  assert.match(src, /\.eq\('live', true\)\.not\('fee_minor', 'is', null\)/);
  assert.match(src, /line\.net_due_minor \+= gross - buy - \(adyenCost \?\? 0\);/);
  assert.match(src, /l\.net_due_minor -= l\.adyen_cost_estimated_minor;/);
  const ui = readFileSync(new URL('../admin/sections/AdminReseller.jsx', import.meta.url), 'utf8');
  assert.match(ui, /<th>Adyen cost<\/th>/);
  assert.match(ui, /clause 5\.1 of the reseller agreement/);
  // an invoice made before Adyen cost reprints with the old words
  assert.match(ui, /adyenOf\(inv\.breakdown\) != null\s*\?/);
  // Adyen cost moving after an invoice is made never says void it
  assert.match(ui, /const paymentsChanged = live &&/);
  // no Adyen cost known for a currency: no invoice
  assert.match(src, /if \(knownVol <= 0 && uncosted > 0\) costUnknown\.add\(cur\);/);
  assert.match(src, /const ready = targets\.filter\(\(s\) => !s\.totals\.adyen_cost_unknown\);/);
  assert.match(src, /for \(const s of ready\) \{/);
  assert.match(ui, /callPaymentsAdmin\('reseller_invoice_create', \{ month, currency \}\)/);
  assert.match(ui, /disabled=\{busy \|\| tableMissing \|\| monthOpen \|\| costUnknown\}/);
});
