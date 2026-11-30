// 5.12.157: a gift card SOLD on the POS and then refunded is money back on the "Gift cards" line,
// as the sale was. Coffee Boy Huddersfield, 14 Nov 2026: 4 gift cards of 5.00 sold and refunded
// blocked the Xero day ("The refund lines come to 6.75 but the day's refunds are 26.75").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planXeroInvoiceDay } from '../../../supabase/functions/_shared/xeroInvoicePlan.js';
import { planJournalDay } from '../../../supabase/functions/_shared/qboDailyPlan.js';
import { buildGroupedDay, makeGroupResolver } from '../../../supabase/functions/_shared/accountingGroups.js';
import { resolverMapping } from '../../../supabase/functions/_shared/qboPlan.js';
import { refundParts } from '../../../supabase/functions/_shared/accountingDay.js';
import { UK, DAY, DATE, UK_TAX, CATEGORIES, saleRows, mapping, DETAIL, SITE, at, atMs } from './xeroInvoiceFixtures.js';

const giftLine = (qty, extra = {}) => ({ qty, uid: 'g1', kind: 'gift_card_sale', name: 'Gift card', price: 5, itemId: 'gift_card', taxExempt: true, noDiscount: true, ...extra });
// The live row's shape: a card check that sold only gift cards, legacy tax record, no tenders column.
const giftCheck = (id, refund) => ({
  id, closed_at: at(5), total: 20, subtotal: 20, tip: 0, service: 0, tax_amount: 0,
  tax_breakdown: { total: 20, subtotal: 20, totalTax: 0, breakdown: [], source: 'repair' },
  method: 'card', payment_method: null, status: refund ? 'refunded' : 'closed', voided: false, processor: 'adyen',
  items: [giftLine(4)], discounts: [],
  refunds: refund ? [{ id: 'ref-1', amount: 20, taxAmount: 0, tipAmount: 0, serviceAmount: 0, tenderMethod: 'card', cardStatus: 'accepted',
    isFullRefund: true, timestamp: atMs(6), legs: [{ status: 'accepted', amountMinor: 2000, processor: 'adyen' }], ...refund }] : [],
});
const grouped = (sales, refunds) => buildGroupedDay({ day: DAY, saleRows: sales, refundRows: refunds, venue: UK, taxRates: UK_TAX, resolver: makeGroupResolver(mapping(), CATEGORIES) });
const plan = (g) => planXeroInvoiceDay(g, { mapping: mapping(), detail: DETAIL, site: SITE, date: DATE, currency: 'GBP' });

test('the refund of gift cards sold on the POS is a Gift cards line, and the day is not blocked', () => {
  const sold = giftCheck('chk-gift', { items: [giftLine(4, { refundQty: 4 })] });
  const g = grouped([...saleRows(), sold], [sold]);
  assert.equal(g.groups.giftRefunded, 2000);
  assert.equal(g.summary.refunds.totals.gross, 2000);
  assert.equal(g.summary.refunds.totals.gift, 2000);
  assert.equal(g.summary.refunds.totals.sales, 0, 'no goods were refunded');
  const p = plan(g);
  assert.deepEqual(p.blocked, []);
  const refundLines = p.invoice.lines.filter((l) => l.refund);
  assert.deepEqual(refundLines.map((l) => [l.description, l.amount, l.tax]), [['Refund: Gift cards', -2000, 0]]);
  assert.equal(p.payments.reduce((s, x) => s + x.amount, 0), p.invoice.total);
});

test('a full refund with no item list, and an amount only refund, give back their gift card share', () => {
  const full = refundParts({ amount: 20, isFullRefund: true, tenderMethod: 'card', cardStatus: 'accepted', tipAmount: 0, serviceAmount: 0 }, giftCheck('a'), null);
  assert.equal(full.parts.reduce((s, p) => s + p.gift, 0), 2000);
  assert.equal(full.parts.reduce((s, p) => s + p.sales, 0), 0);
  // Half a check of 10.00 gift cards and 10.00 of coffee, 10.00 refunded by amount: 5.00 is gift money.
  const mixed = { ...giftCheck('b'), total: 20, items: [giftLine(2), { qty: 1, uid: 'c1', name: 'Coffee', price: 10, itemId: 'x' }] };
  const part = refundParts({ amount: 10, tenderMethod: 'card', cardStatus: 'accepted', tipAmount: 0, serviceAmount: 0 }, mixed, null);
  assert.equal(part.parts.reduce((s, p) => s + p.gift, 0), 500);
  assert.equal(part.parts.reduce((s, p) => s + p.sales + p.gift, 0), 1000);
  // A check that sold no gift card: exactly as before.
  const plain = refundParts({ amount: 3, tenderMethod: 'card', cardStatus: 'accepted', tipAmount: 0, serviceAmount: 0 }, { ...giftCheck('c'), items: [{ qty: 1, name: 'Tea', price: 3 }] }, null);
  assert.equal(plain.parts.reduce((s, p) => s + (p.gift || 0), 0), 0);
  assert.equal(plain.parts.reduce((s, p) => s + p.sales, 0), 300);
});

test('QuickBooks daily entry takes the same Gift cards refund line', () => {
  const MAP = {
    accounts: { otherSales: '50', serviceCharge: '51', discounts: '52', comps: '53', salesTax: '60', tipsPayable: '61', giftCards: '62', deposits: '63', overShort: '70', cardFees: '71', payoutBank: '35' },
    tenders: { card: '80', cash: '81', gift_card: '62', unallocated: '80' }, categories: {},
  };
  const sold = giftCheck('chk-gift', { items: [giftLine(4, { refundQty: 4 })] });
  const g = buildGroupedDay({ day: DAY, saleRows: [...saleRows(), sold], refundRows: [sold], venue: UK, taxRates: UK_TAX, resolver: makeGroupResolver(resolverMapping(MAP), CATEGORIES) });
  const p = planJournalDay(g, { mapping: MAP, date: DATE, locationId: 'L' });
  assert.deepEqual(p.blocked, []);
  assert.ok(JSON.stringify(p).includes('"kind":"refund_gift"'), 'a Refund: Gift cards line');
  assert.match(JSON.stringify(p), /"kind":"refund_gift","description":"Refund: Gift cards","account":"62","amount":-2000/);
});
