// 5.12.153: fixes from the QuickBooks review of 5.12.131 to 5.12.144.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planJournalDay } from '../../supabase/functions/_shared/qboDailyPlan.js';
import { buildGroupedDay, makeGroupResolver } from '../../supabase/functions/_shared/accountingGroups.js';
import { resolverMapping } from '../../supabase/functions/_shared/qboPlan.js';
import { salesTaxReport, daysAgainstSent } from '../../supabase/functions/_shared/salesTaxReport.js';
import { UK, UK_TAX, DATE, DAY, CATEGORIES, saleRows } from './accounting/xeroInvoiceFixtures.js';

const MAP = {
  accounts: { otherSales: '50', serviceCharge: '51', discounts: '52', comps: '53', salesTax: '60', tipsPayable: '61', giftCards: '62', deposits: '63', overShort: '70', cardFees: '71', payoutBank: '35' },
  tenders: { card: '80', cash: '81', gift_card: '62', unallocated: '80' }, categories: {},
};
const src = (p) => readFileSync(new URL(`../../supabase/functions/${p}`, import.meta.url), 'utf8');

test('sales tax report books the same tax as the daily entry at an included tax site with a loyalty reward', () => {
  const rows = saleRows();
  const g = buildGroupedDay({ day: DAY, saleRows: rows, refundRows: [], venue: UK, taxRates: UK_TAX, resolver: makeGroupResolver(resolverMapping(MAP), CATEGORIES) });
  const p = planJournalDay(g, { mapping: MAP, date: DATE, locationId: 'L' });
  assert.deepEqual(p.blocked, []);
  const rep = salesTaxReport({ saleRows: rows, refundRows: [], window: { fromMs: DAY.fromMs, toMs: DAY.toMs }, days: [{ ymd: DATE, fromMs: DAY.fromMs, toMs: DAY.toMs }], taxRates: UK_TAX });
  const ds = daysAgainstSent(rep.days, [{ ref_date: DATE, status: 'ok', qbo_id: '1', detail: { totals: { tax: p.totals.tax / 100 } } }]);
  assert.equal(rep.days[0].tax, p.totals.tax);
  assert.equal(ds[0].state, 'same');
});

test('a day paid with a gift card warns that online gift card sales are not sent', () => {
  const rows = saleRows();
  const g = buildGroupedDay({ day: DAY, saleRows: rows, refundRows: [], venue: UK, taxRates: UK_TAX, resolver: makeGroupResolver(resolverMapping(MAP), CATEGORIES) });
  const usedGift = (g.summary?.sales?.byMethod || []).some((r) => r.kind === 'gift_card' && r.gross);
  const p = planJournalDay(g, { mapping: MAP, date: DATE, locationId: 'L' });
  assert.equal(p.warnings.some((w) => w.code === 'online_gift_not_posted'), usedGift);
});

test('qbo-sales: request ids follow the content; the morning post catches up and notes failures', () => {
  const s = src('qbo-sales/index.ts');
  assert.match(s, /requestId: `jeu-\$\{plan\.payload\.TxnDate\}-\$\{h\}-\$\{current\.SyncToken\}-\$\{plan\.hash\}`/);
  assert.match(s, /requestId: `jec-\$\{plan\.payload\.TxnDate\}-\$\{h\}-\$\{plan\.hash\}-\$\{shortHash\(row\.updated_at\)\}`/);
  assert.doesNotMatch(s, /-\$\{version\}` \}\)/);
  assert.match(s, /let first = addDays\(newest, -6\)/);
  assert.match(s, /noteDay\(locationId, realmRef, autoDate, autoPrior, 'error'/);
});

test('qbo-bills: close date and currency rules, blocked rows back off, the auto job pages oldest first', () => {
  const s = src('qbo-bills/index.ts');
  assert.equal((s.match(/await postRefusal\(/g) || []).length, 3, 'bill, supplier credit and stock journal');
  assert.match(s, /mayPostDate\(txnDate, facts\.prefs\)/);
  assert.match(s, /currencyGap\(/);
  assert.match(s, /noteBlocked\(locationId, conn\.realm_id, 'bill'/);
  assert.match(s, /noteBlocked\(locationId, conn\.realm_id, 'vendor_credit'/);
  assert.match(s, /\.order\(dateCol, \{ ascending: true \}\)\.order\('id', \{ ascending: true \}\)\.range\(off, off \+ 499\)/);
  assert.match(s, /if \(r\.status === 'sending'\) return Date\.now\(\) - Date\.parse\(r\.updated_at\) > LOCK_MS/);
  assert.doesNotMatch(s, /\.limit\(1000\)/);
  assert.match(s, /requestId: `stu-\$\{w\.to\}-\$\{shortHash\(locationId\)\}-\$\{current\.SyncToken\}/);
});
