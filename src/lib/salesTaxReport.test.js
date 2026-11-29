// D4 (5.12.144): the sales tax report for filing, from records the real tax engine writes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLocalTaxCtx, computeOrderTaxUnified } from './taxCompute.js';
import { salesTaxReport, checkTaxLines, daysAgainstSent, salesTaxCsv, UNSAVED_LINE } from '../../supabase/functions/_shared/salesTaxReport.js';
import { buildAccountingDay } from '../../supabase/functions/_shared/accountingDay.js';

const line = (id, name, jurisdiction, rate, sortOrder) => ({ id, name, jurisdiction, lineType: 'rate', rate, flatAmount: 0, mode: 'exclusive', compound: false, taxable: false, taxBasis: 'post_discount', orderTypes: ['all'], sortOrder, active: true });
// Utah, Sandy: prepared food 7.45% sales tax + 1% restaurant tax; grocery food 3%.
const PREPARED = { id: 'p-prep', name: 'Prepared food', rounding: { mode: 'half_up', level: 'invoice' }, active: true, generatedFromRateId: null,
  lines: [line('ut', 'Sales and use tax', 'Sandy, Utah', 0.0745, 0), line('rest', 'Restaurant tax', 'Salt Lake County', 0.01, 1)] };
const GROCERY = { id: 'p-groc', name: 'Grocery food', rounding: { mode: 'half_up', level: 'invoice' }, active: true, generatedFromRateId: null,
  lines: [line('gr', 'Grocery food tax', 'Sandy, Utah', 0.03, 0)] };
const RATES = [{ id: 'st', name: 'Sales tax', rate: 0.0845, type: 'exclusive', is_default: true, active: true }];
const ctx = buildLocalTaxCtx({ taxProfiles: [PREPARED, GROCERY], menuCategories: [{ id: 'food', tax_profile_id: 'p-prep' }, { id: 'groc', tax_profile_id: 'p-groc' }], taxRates: [] });

const DAY1 = { ymd: '2026-12-01', fromMs: Date.parse('2026-12-01T11:00:00Z'), toMs: Date.parse('2026-12-02T11:00:00Z') };
const DAY2 = { ymd: '2026-12-02', fromMs: DAY1.toMs, toMs: Date.parse('2026-12-03T11:00:00Z') };
const WINDOW = { fromMs: DAY1.fromMs, toMs: DAY2.toMs };
const at = (d, h) => new Date(d.fromMs + h * 3600000).toISOString();
const r2 = (v) => Math.round(v * 100) / 100;

// A closed check as the POS saves it: the engine's whole result as tax_breakdown, one card tender.
function check(id, items, closedAt, extra = {}) {
  const t = computeOrderTaxUnified(items, ctx, 'dine-in');
  const tax = r2(t.totalTax);
  const total = r2(t.subtotal + tax);
  return { id, ref: id, closed_at: closedAt, total, subtotal: t.subtotal, tip: 0, service: 0, tax_amount: tax, tax_breakdown: t, status: 'closed', refunds: [],
    tenders: [{ method: 'card', amount: total, tip: 0, processor: 'adyen' }], ...extra };
}

const burgerAndDough = check('A1', [{ id: 'burger', price: 20, qty: 1, cat: 'food' }, { id: 'dough', price: 10, qty: 1, cat: 'groc' }], at(DAY1, 2));
const twoBurgers = check('A2', [{ id: 'burger', price: 20, qty: 2, cat: 'food' }], at(DAY2, 3));
const noTax = { id: 'A3', ref: 'A3', closed_at: at(DAY2, 4), total: 5, subtotal: 5, tip: 0, service: 0, tax_amount: 0, tax_breakdown: null, status: 'closed', refunds: [], tenders: [{ method: 'cash', amount: 5, tip: 0 }] };

test('the engine record gives one line per tax, with its place, rate and taxable sales', () => {
  const ls = checkTaxLines(burgerAndDough).sort((a, b) => b.taxable - a.taxable || b.rate - a.rate);
  assert.deepEqual(ls.map((l) => [l.name, l.place, l.rate, l.mode, l.taxable]), [
    ['Sales and use tax', 'Sandy, Utah', 7.45, 'added', 2000],
    ['Restaurant tax', 'Salt Lake County', 1, 'added', 2000],
    ['Grocery food tax', 'Sandy, Utah', 3, 'added', 1000],
  ]);
});

test('a period: taxable sales and tax per line, sales with no tax, and the lines add up to the booked tax', () => {
  const rep = salesTaxReport({ saleRows: [burgerAndDough, twoBurgers, noTax], refundRows: [], window: WINDOW, days: [DAY1, DAY2], taxRates: RATES });
  const by = Object.fromEntries(rep.lines.map((l) => [l.name, l]));
  // 7.45% of 20 = 1.49, of 40 = 2.98; 1% of 20 = 0.20, of 40 = 0.40; 3% of 10 = 0.30.
  assert.deepEqual([by['Sales and use tax'].taxable, by['Sales and use tax'].tax], [6000, 149 + 298]);
  assert.deepEqual([by['Restaurant tax'].taxable, by['Restaurant tax'].tax], [6000, 20 + 40]);
  assert.deepEqual([by['Grocery food tax'].taxable, by['Grocery food tax'].tax], [1000, 30]);
  assert.equal(rep.totals.sales, 3000 + 4000 + 500);
  assert.equal(rep.totals.noTax, 500);
  assert.equal(by['Restaurant tax'].notTaxed, 7500 - 6000, 'the dough and the untaxed sale are outside the restaurant tax');
  assert.equal(rep.totals.tax, 149 + 20 + 30 + 298 + 40);
  assert.ok(rep.check.ok);
  assert.deepEqual(rep.days.map((d) => [d.ymd, d.tax, d.sales]), [['2026-12-01', 199, 3000], ['2026-12-02', 338, 4500]]);
});

test('the tax is the same figure the daily journal entry posts (the accounting day), refunds included', () => {
  const refunded = { ...twoBurgers, refunds: [{ id: 'r1', amount: 21.69, taxAmount: 1.69, timestamp: at(DAY2, 5), tenderMethod: 'card' }] };
  const rows = [burgerAndDough, refunded, noTax];
  const rep = salesTaxReport({ saleRows: rows, refundRows: [refunded], window: WINDOW, days: [DAY1, DAY2], taxRates: RATES });
  const acc = buildAccountingDay({ day: { ymd: 'x', ...WINDOW }, saleRows: rows, refundRows: [refunded], venue: {}, taxRates: RATES });
  const booked = acc.sales.totals.tax + acc.sales.credits.tax - acc.refunds.totals.tax - acc.refunds.credits.tax;
  assert.equal(rep.totals.tax, booked);
  assert.equal(rep.refunds.tax, 169);
  const by = Object.fromEntries(rep.lines.map((l) => [l.name, l]));
  // Half of the two burgers back: 1.69 of their 3.38 tax, split as the sale booked it (2.98 : 0.40).
  assert.equal(by['Sales and use tax'].refundTax + by['Restaurant tax'].refundTax, 169);
  assert.equal(by['Restaurant tax'].refundTax, 20);
  assert.equal(by['Restaurant tax'].refundTaxable, 2000);
  assert.equal(by['Sales and use tax'].netTaxable, 6000 - 2000);
  assert.ok(rep.check.ok);
  assert.equal(rep.days[1].tax, 338 - 169);
});

test('a refund made in the period on a sale from before it comes off; a sale before it is not counted', () => {
  const old = { ...check('OLD', [{ id: 'burger', price: 20, qty: 1, cat: 'food' }], '2026-11-20T18:00:00Z'), refunds: [{ id: 'r', amount: 21.69, taxAmount: 1.69, isFullRefund: true, timestamp: at(DAY1, 1), tenderMethod: 'card' }] };
  const rep = salesTaxReport({ saleRows: [old], refundRows: [old], window: WINDOW, days: [DAY1, DAY2], taxRates: RATES });
  assert.equal(rep.sales.tax, 0);
  assert.equal(rep.refunds.tax, 169);
  assert.equal(rep.totals.tax, -169);
  assert.ok(rep.check.ok);
});

test('a sale with tax but no saved lines, and a sale with no tax recorded, are named', () => {
  const bare = { ...burgerAndDough, id: 'B1', ref: 'B1', tax_breakdown: null };
  const notRec = { ...noTax, id: 'B2', ref: 'B2', tax_amount: null };
  const rep = salesTaxReport({ saleRows: [bare, notRec], window: WINDOW, days: [DAY1, DAY2], taxRates: RATES });
  assert.equal(rep.unsavedCount, 1);
  assert.equal(rep.lines.find((l) => l.key === UNSAVED_LINE).tax, 199);
  assert.deepEqual(rep.notRecorded, ['B2']);
  assert.ok(rep.check.ok);
  assert.throws(() => salesTaxReport({ window: { fromMs: 2, toMs: 1 } }), /Choose a period/);
});

test('each day beside what was sent to QuickBooks, and the CSV', () => {
  const rep = salesTaxReport({ saleRows: [burgerAndDough, twoBurgers, noTax], window: WINDOW, days: [DAY1, DAY2], taxRates: RATES });
  const ds = daysAgainstSent(rep.days, [
    { ref_date: '2026-12-01', status: 'ok', qbo_id: '207', detail: { totals: { tax: 1.99 }, number: 'SOS-20261201-AAAAAA' } },
  ]);
  assert.deepEqual(ds.map((d) => [d.ymd, d.state, d.sent]), [['2026-12-01', 'same', 199], ['2026-12-02', 'not_sent', null]]);
  const ds2 = daysAgainstSent(rep.days, [{ ref_date: '2026-12-02', status: 'ok', qbo_id: '9', detail: { totals: { tax: 3.00 } } }]);
  assert.equal(ds2[1].state, 'different');
  const csv = salesTaxCsv({ ...rep, daysSent: ds }, { siteName: 'Sandy', from: '2026-12-01', to: '2026-12-02', currency: 'USD' });
  assert.match(csv, /"Restaurant tax","Salt Lake County","1%","60.00","0.60"/);
  assert.match(csv, /"Tax owed","5.37"/);
  assert.match(csv, /"2026-12-01","30.00","1.99","1.99"/);
});
