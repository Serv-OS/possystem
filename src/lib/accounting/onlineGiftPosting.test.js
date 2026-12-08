// 5.12.231: gift cards sold ONLINE post to the Gift cards account in the daily QuickBooks entry
// and the daily Xero invoice (Peter, 7 Dec 2026: "we defo need a balance for gift cards in the
// accountancy system"). Full card value to the liability, promo discount to Promotions or
// Discounts, the money paid into card clearing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planJournalDay } from '../../../supabase/functions/_shared/qboDailyPlan.js';
import { planXeroInvoiceDay, seenFromGrouped } from '../../../supabase/functions/_shared/xeroInvoicePlan.js';
import { onlineGiftDay, ONLINE_GIFT_POST_FROM } from '../../../supabase/functions/_shared/giftPromo.js';
import { buildGroupedDay, makeGroupResolver } from '../../../supabase/functions/_shared/accountingGroups.js';
import { resolverMapping } from '../../../supabase/functions/_shared/qboPlan.js';
import { UK, UK_TAX, DATE, DAY, CATEGORIES, saleRows, mapping, DETAIL, SITE } from './xeroInvoiceFixtures.js';

const QBO_MAP = {
  accounts: { otherSales: '50', serviceCharge: '51', discounts: '52', comps: '53', salesTax: '60', tipsPayable: '61', giftCards: '62', deposits: '63' },
  tenders: { card: '80', cash: '81', gift_card: '62', unallocated: '80' },
  categories: {},
};
const at = (h) => new Date(DAY.fromMs + h * 3600000).toISOString();
// $50 for $40 with a code, a $100 card at full price, one not fulfilled, one the day after.
const PURCHASES = [
  { amount_minor: 5000, charge_minor: 4000, promo_code: 'xmas', status: 'fulfilled', fulfilled_at: at(2) },
  { amount_minor: 10000, status: 'fulfilled', fulfilled_at: at(3) },
  { amount_minor: 2500, status: 'pending', fulfilled_at: null },
  { amount_minor: 2500, status: 'fulfilled', fulfilled_at: new Date(DAY.toMs + 1000).toISOString() },
];
const OG = onlineGiftDay(PURCHASES, DAY.fromMs, DAY.toMs);
const sum = (lines, f = () => true) => lines.filter(f).reduce((s, l) => s + l.amount, 0);
const empty = () => buildGroupedDay({ day: DAY, saleRows: [], refundRows: [], venue: UK, taxRates: UK_TAX, resolver: makeGroupResolver(resolverMapping(QBO_MAP), CATEGORIES) });

test('the day: two cards, 150.00 owed, 140.00 paid, 10.00 promo discount', () => {
  assert.deepEqual({ count: OG.count, value: OG.value, paid: OG.paid, discount: OG.discount }, { count: 2, value: 15000, paid: 14000, discount: 1000 });
  assert.equal(onlineGiftDay([], DAY.fromMs, DAY.toMs), null);
  assert.equal(ONLINE_GIFT_POST_FROM, '2026-12-07');
});

test('QuickBooks: a day with only online gift cards balances: credit Gift cards, debit promo and card clearing', () => {
  const g = empty(); g.groups.onlineGift = OG;
  const p = planJournalDay(g, { mapping: QBO_MAP, date: DATE, siteName: 'Leeds', locationId: 'L1' });
  assert.deepEqual(p.blocked, []);
  assert.equal(p.empty, false);
  assert.equal(sum(p.lines), 0);
  assert.deepEqual(p.lines.map((l) => [l.kind, l.account, l.amount]), [
    ['gift_online', '62', 15000], ['gift_online_promo', '52', -1000], ['gift_online_payment', '80', -14000],
  ]);
  assert.equal(p.totals.onlineGift, 15000);
});

test('QuickBooks: added to a normal day, still balanced; no promo line without a discount', () => {
  const g = buildGroupedDay({ day: DAY, saleRows: saleRows(), refundRows: [], venue: UK, taxRates: UK_TAX, resolver: makeGroupResolver(resolverMapping(QBO_MAP), CATEGORIES) });
  const before = planJournalDay(g, { mapping: QBO_MAP, date: DATE, locationId: 'L1' });
  g.groups.onlineGift = { count: 1, value: 10000, paid: 10000, discount: 0 };
  const p = planJournalDay(g, { mapping: QBO_MAP, date: DATE, locationId: 'L1' });
  assert.deepEqual(p.blocked, before.blocked);
  assert.equal(sum(p.lines), 0);
  assert.equal(p.lines.filter((l) => l.kind === 'gift_online_promo').length, 0);
  assert.equal(p.totals.credit, before.totals.credit + 10000);
});

test('QuickBooks: no Gift cards account chosen stops the day', () => {
  const g = empty(); g.groups.onlineGift = OG;
  const p = planJournalDay(g, { mapping: { ...QBO_MAP, accounts: { ...QBO_MAP.accounts, giftCards: undefined } }, date: DATE, locationId: 'L1' });
  assert.ok(p.blocked.some((b) => b.code === 'account_giftCards'));
});

test('Xero: the invoice carries the card value to the liability, the promo as a minus line, the money in card clearing', () => {
  const m = mapping();
  const g = buildGroupedDay({ day: DAY, saleRows: saleRows(), refundRows: [], venue: UK, taxRates: UK_TAX, resolver: makeGroupResolver(m, CATEGORIES) });
  const before = planXeroInvoiceDay(g, { mapping: m, detail: DETAIL, site: SITE, date: DATE, currency: 'GBP' });
  g.groups.onlineGift = OG;
  const p = planXeroInvoiceDay(g, { mapping: m, detail: DETAIL, site: SITE, date: DATE, currency: 'GBP' });
  assert.deepEqual(p.blocked, before.blocked);
  const lines = p.invoice.lines;
  assert.ok(lines.some((l) => l.account === '830' && l.amount === 15000 && l.taxType === 'NONE'));
  assert.ok(lines.some((l) => l.kind === 'gift_online_promo' && l.account === '405' && l.amount === -1000));
  assert.equal(p.invoice.total, before.invoice.total + 14000);
  const card = (x) => x.payments.find((y) => y.account === 'CARDCLR')?.amount || 0;
  assert.equal(card(p), card(before) + 14000);
  assert.equal(p.payments.reduce((s, x) => s + x.amount, 0), p.invoice.total);
});

test('Xero: a day with only online gift cards is an invoice paid into card clearing', () => {
  const m = mapping();
  const g = buildGroupedDay({ day: DAY, saleRows: [], refundRows: [], venue: UK, taxRates: UK_TAX, resolver: makeGroupResolver(m, CATEGORIES) });
  g.groups.onlineGift = OG;
  const p = planXeroInvoiceDay(g, { mapping: m, detail: DETAIL, site: SITE, date: DATE, currency: 'GBP' });
  assert.deepEqual(p.blocked, []);
  assert.equal(p.invoice.total, 14000);
  assert.deepEqual(p.payments.map((x) => [x.account, x.amount]), [['CARDCLR', 14000]]);
  const seen = seenFromGrouped(g);
  assert.equal(seen.gift, true);
  assert.ok(seen.discountGroups.includes('promo'));
});

test('wiring: both posting paths read the day\'s online gift card sales', () => {
  const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.match(read('../../../supabase/functions/qbo-sales/index.ts'), /groups\.onlineGift = await loadOnlineGiftDay\(platform, locationId, date, loaded\.day/);
  assert.match(read('../../../supabase/functions/_shared/xeroInvoicePost.ts'), /groups\.onlineGift = await loadOnlineGiftDay\(platform, locationId, date, loaded\.day\)/);
  const loader = read('../../../supabase/functions/_shared/onlineGiftDay.ts');
  assert.match(loader, /\.eq\('status', 'fulfilled'\)/);
  assert.match(loader, /date < ONLINE_GIFT_POST_FROM/);
  assert.match(loader, /if \(error\) throw/);
});
