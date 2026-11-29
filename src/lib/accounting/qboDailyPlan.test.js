// D2 (5.12.138): the QuickBooks daily sales journal entry, planned from the same grouped day as
// the Xero daily invoice (xeroInvoiceFixtures.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { planJournalDay, journalNumber, autoDay, shortHash } from '../../../supabase/functions/_shared/qboDailyPlan.js';
import { buildGroupedDay, makeGroupResolver } from '../../../supabase/functions/_shared/accountingGroups.js';
import { businessDayWindow, addDays } from '../../../supabase/functions/_shared/businessDay.js';
import { resolverMapping, newMethods, previewTenders } from '../../../supabase/functions/_shared/qboPlan.js';
import { UK, UK_TAX, DATE, DAY, CATEGORIES, saleRows, refundRows, rng, generatedCheck } from './xeroInvoiceFixtures.js';

const QBO_MAP = {
  accounts: { otherSales: '50', serviceCharge: '51', discounts: '52', comps: '53', salesTax: '60', tipsPayable: '61', giftCards: '62', deposits: '63', overShort: '70', cardFees: '71', payoutBank: '35' },
  tenders: { card: '80', cash: '81', gift_card: '62', unallocated: '80' },
  categories: { 'cat-drinks_1e945c26': '41' },
};
const LOC = '0b7e2c1a-1111-4222-8333-444455556666';
const grouped = (sales, refunds = [], m = QBO_MAP, venue = UK, taxRates = UK_TAX, day = DAY) =>
  buildGroupedDay({ day, saleRows: sales, refundRows: refunds, venue, taxRates, resolver: makeGroupResolver(resolverMapping(m), CATEGORIES) });
const sum = (lines, f = () => true) => lines.filter(f).reduce((s, l) => s + l.amount, 0);

test('a UK day balances to the cent; tax is the till\'s VAT; each payment method is its gross', () => {
  const g = grouped(saleRows(), refundRows());
  const p = planJournalDay(g, { mapping: QBO_MAP, date: DATE, siteName: 'Coffee Boy Leeds', locationId: LOC, qboLocationId: '7' });
  assert.deepEqual(p.blocked, []);
  assert.equal(p.totals.credit, p.totals.debit);
  assert.equal(sum(p.lines), 0);
  const st = g.summary.sales.totals, rt = g.summary.refunds.totals;
  assert.equal(sum(p.lines, (l) => l.kind === 'tax'), st.tax, 'sales tax line = the VAT the till booked');
  assert.equal(sum(p.lines, (l) => l.kind === 'refund_tax'), -rt.tax);
  assert.equal(-sum(p.lines, (l) => l.kind === 'payment'), st.gross, 'payments = the day\'s money');
  assert.equal(sum(p.lines, (l) => l.kind === 'refund_payment'), rt.gross);
  assert.equal(sum(p.lines, (l) => l.kind === 'tip'), st.tip);
  // Drinks (and its Coffee sub category) post to their own account; the rest to Sales (everything else).
  const accounts = new Set(p.lines.filter((l) => l.kind === 'sales').map((l) => l.account));
  assert.deepEqual([...accounts].sort(), ['41', '50']);
  // The QuickBooks payload: positive amounts, Debit or Credit, the Location on every line, 19 character number.
  assert.ok(p.payload.Line.every((l) => l.Amount > 0 && ['Debit', 'Credit'].includes(l.JournalEntryLineDetail.PostingType) && l.JournalEntryLineDetail.DepartmentRef.value === '7'));
  const cr = p.payload.Line.filter((l) => l.JournalEntryLineDetail.PostingType === 'Credit').reduce((s, l) => s + Math.round(l.Amount * 100), 0);
  const db = p.payload.Line.filter((l) => l.JournalEntryLineDetail.PostingType === 'Debit').reduce((s, l) => s + Math.round(l.Amount * 100), 0);
  assert.equal(cr, db);
  assert.equal(p.payload.DocNumber.length, 19);
  assert.match(p.payload.PrivateNote, /ServOS daily sales, Coffee Boy Leeds, 29 Sep 2026/);
  assert.ok(p.lines.some((l) => l.description.startsWith('Refund: ')));
});

test('US: a $10 item, a $2 loyalty reward, $0.80 tax, card $8.80: sales 10.00, reward 2.00, tax 0.80', () => {
  const US10_TAX = [{ id: 'st', name: 'Sales tax', code: 'ST', rate: 0.1, type: 'exclusive', is_default: true, active: true }];
  const NY = { timezone: 'America/New_York', dayStart: '04:00' };
  const day = businessDayWindow(DATE, NY.timezone, NY.dayStart);
  const row = { id: 'USL', closed_at: new Date(day.fromMs + 3600000).toISOString(), total: 10.8, tip: 0, service: 0, tax_amount: 0.8,
    tax_breakdown: { totalTax: 0.8, total: 8.8, hasExclusiveTax: true, breakdown: [{ rate: { id: 'st', rate: 0.1, type: 'exclusive' }, gross: 8.0, tax: 0.8 }] },
    items: [{ uid: 'u1', cat: 'cat-hot_1e945c26', itemId: 'm1', qty: 1, price: 10, taxRateId: 'st' }],
    tenders: [{ method: 'loyalty', amount: 2.0, tip: 0 }, { method: 'card', amount: 8.8, tip: 0, processor: 'adyen' }] };
  const g = grouped([row], [], QBO_MAP, NY, US10_TAX, day);
  const p = planJournalDay(g, { mapping: QBO_MAP, date: DATE, siteName: 'Mozz Sandy', locationId: LOC });
  assert.deepEqual(p.blocked, []);
  assert.deepEqual(p.lines.map((l) => [l.kind, l.account, l.amount]), [
    ['sales', '41', 1000], ['discount', '52', -200], ['tax', '60', 80], ['payment', '80', -880],
  ]);
  assert.ok(p.payload.Line.every((l) => !l.JournalEntryLineDetail.DepartmentRef), 'no Location when the site has none');
});

test('nothing posts without an account: a new payment method, or a missing role', () => {
  const rows = saleRows();
  rows.push({ ...rows[4], id: 'F', tenders: [{ method: 'DoorDash', amount: 8.0, tip: 0 }] });
  const p = planJournalDay(grouped(rows), { mapping: QBO_MAP, date: DATE, locationId: LOC });
  assert.ok(p.blocked.some((b) => /No account is chosen for doordash payments \(8\.00\)/.test(b.message)));
  const noTax = { ...QBO_MAP, accounts: { ...QBO_MAP.accounts, salesTax: '' } };
  const q = planJournalDay(grouped(saleRows()), { mapping: noTax, date: DATE, locationId: LOC });
  assert.ok(q.blocked.some((b) => /Choose the sales tax owed account/.test(b.message)));
});

test('card fees: debit card fees, credit card clearing, only for the card money they were read for', () => {
  const g = grouped(saleRows());
  const cardSales = g.summary.sales.byMethod.filter((r) => r.kind === 'card').reduce((s, r) => s + r.gross, 0);
  const p = planJournalDay(g, { mapping: QBO_MAP, date: DATE, locationId: LOC, cardFees: { charged: 45, returned: 0, cardSales, cardRefunds: 0, unknown: [] } });
  assert.deepEqual(p.lines.filter((l) => l.kind === 'fee').map((l) => [l.account, l.amount]), [['71', -45], ['80', 45]]);
  assert.equal(sum(p.lines), 0);
  assert.equal(p.totals.fees, 45);
  const off = planJournalDay(g, { mapping: QBO_MAP, date: DATE, locationId: LOC, cardFees: { charged: 45, returned: 0, cardSales: cardSales + 1, cardRefunds: 0, unknown: [] } });
  assert.ok(!off.lines.some((l) => l.kind === 'fee'));
  assert.ok(off.warnings.some((w) => w.code === 'card_fees_not_posted'));
});

test('a tax hold stops the day, as in Xero', () => {
  const rows = saleRows();
  rows.push({ id: 'H', closed_at: rows[0].closed_at, total: 5, tip: 0, service: 0, tax_amount: null, items: [{ uid: 'h', cat: 'cat-hot_1e945c26', itemId: 'x', qty: 1, price: 5, taxRateId: 'r20' }], tenders: [{ method: 'card', amount: 5, tip: 0, processor: 'adyen' }] });
  const p = planJournalDay(grouped(rows), { mapping: QBO_MAP, date: DATE, locationId: LOC });
  assert.ok(p.blocked.some((b) => b.code === 'vat_not_recorded'));
});

test('200 generated days: every entry balances and the payments are the money', () => {
  for (let seed = 1; seed <= 200; seed++) {
    const r = rng(seed);
    const rows = Array.from({ length: 6 }, (_, i) => generatedCheck(r, `S${seed}-${i}`, 1 + i));
    const g = grouped(rows);
    const p = planJournalDay(g, { mapping: QBO_MAP, date: DATE, locationId: LOC });
    const real = p.blocked.filter((b) => !/vat_not_recorded|tax_unplaced/.test(b.code));
    assert.deepEqual(real, [], `seed ${seed}`);
    if (p.blocked.length) continue;
    assert.equal(sum(p.lines), 0, `seed ${seed} balances`);
    assert.equal(-sum(p.lines, (l) => l.kind === 'payment'), g.summary.sales.totals.gross, `seed ${seed} money`);
  }
});

test('journal number, the nightly day, the hash', () => {
  assert.equal(journalNumber(LOC, '2026-11-29'), `SOS-20261129-${shortHash(LOC).slice(0, 6).toUpperCase()}`);
  assert.ok(journalNumber(LOC, '2026-11-29').length <= 21);
  const start = Date.parse('2026-11-29T11:00:00Z');
  assert.equal(autoDay(start + 5 * 3600000, '2026-11-29', start, addDays), '2026-11-28', '5 hours into today: yesterday');
  assert.equal(autoDay(start + 2 * 3600000, '2026-11-29', start, addDays), '2026-11-27', '2 hours in: the day before, so late tills catch up');
  assert.equal(shortHash('a'), shortHash('a'));
  assert.notEqual(shortHash('a'), shortHash('b'));
});

test('5.12.140: a new payment method (DoorDash) never stops the day; Check figures names the account ServOS makes', () => {
  const rows = saleRows();
  rows.push({ ...rows[4], id: 'F', tenders: [{ method: 'DoorDash', amount: 8.0, tip: 0 }] });
  rows.push({ ...rows[4], id: 'V', total: 0, tax_amount: 0, items: [], tenders: [{ method: 'void', amount: 0, tip: 0 }] });
  const g = grouped(rows);
  const missing = newMethods(g.summary, QBO_MAP);
  assert.deepEqual(missing, [{ method: 'doordash', kind: 'other' }], 'a 0.00 Void is not a payment');
  const v = previewTenders(QBO_MAP, missing);
  assert.equal(v.mapping.tenders.doordash, 'new:clear:doordash');
  assert.equal(v.names['new:clear:doordash'], 'ServOS DoorDash Clearing (made when sent)');
  const p = planJournalDay(g, { mapping: v.mapping, date: DATE, locationId: LOC });
  assert.deepEqual(p.blocked, []);
  assert.equal(sum(p.lines), 0);
  const noGift = previewTenders({ ...QBO_MAP, accounts: { ...QBO_MAP.accounts, giftCards: '' }, tenders: {} }, [{ method: 'gift_card', kind: 'gift_card' }]);
  assert.equal(noGift.mapping.tenders.gift_card, undefined, 'a gift card with no gift card account is still stopped');
});

test('5.12.140: the day\'s notes say QuickBooks, never Xero, and never repeat the no VAT hold', () => {
  const rows = saleRows();
  rows.push({ id: 'H', closed_at: rows[0].closed_at, total: 5, tip: 0, service: 0, tax_amount: null, items: [{ uid: 'h', cat: 'cat-hot_1e945c26', itemId: 'x', qty: 1, price: 5, taxRateId: 'r20' }], tenders: [{ method: 'card', amount: 5, tip: 0, processor: 'adyen' }] });
  const p = planJournalDay(grouped(rows), { mapping: QBO_MAP, date: DATE, locationId: LOC });
  assert.ok(p.blocked.some((b) => b.code === 'vat_not_recorded'));
  assert.ok(!p.warnings.some((w) => w.code === 'tax_not_recorded'));
  assert.ok(!p.warnings.some((w) => /Xero/.test(w.message)));
});
