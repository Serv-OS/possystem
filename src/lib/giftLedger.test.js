// D6 (5.12.143): the gift card balances report.
import test from 'node:test';
import assert from 'node:assert/strict';
import { summariseGiftLedger, giftLedgerCsv, kindOf } from '../../supabase/functions/_shared/giftLedger.js';

const T = (card_id, type, amount_minor, location_id, created_at) => ({ card_id, type, amount_minor, location_id, created_at });
const TX = [
  T('a', 'issue', 5000, 'L1', '2026-09-10T12:00:00Z'),
  T('a', 'redeem', -2000, 'L2', '2026-10-05T12:00:00Z'),
  T('b', 'issue', 3000, 'L1', '2026-10-06T12:00:00Z'),
  T('b', 'load', 1000, 'L1', '2026-10-07T12:00:00Z'),
  T('c', 'issue', 2500, 'L2', '2026-10-08T12:00:00Z'),
  T('c', 'void', -2500, null, '2026-10-09T12:00:00Z'),
  T('d', 'issue', 4000, 'L1', '2025-08-01T12:00:00Z'),
  T('e', 'issue', 1500, 'L1', '2026-01-01T12:00:00Z'),
  T('b', 'redeem', -500, 'L1', '2026-11-03T12:00:00Z'),
];
const CARDS = [
  { id: 'a', status: 'active', balance_minor: 3000, issued_at: '2026-09-10T12:00:00Z' },
  { id: 'b', status: 'active', balance_minor: 3500, issued_at: '2026-10-06T12:00:00Z' },
  { id: 'c', status: 'voided', balance_minor: 0 },
  { id: 'd', status: 'active', balance_minor: 4000, issued_at: '2025-08-01T12:00:00Z' },
  { id: 'e', status: 'expired', balance_minor: 1500, expires_at: '2026-07-01T00:00:00Z' },
  { id: 'z', status: 'blank', balance_minor: 0 },
];

test('October: owed at the start + sold + loaded - redeemed - voided = owed at the end, per site too', () => {
  const s = summariseGiftLedger({ tx: TX, cards: CARDS, from: '2026-10-01T00:00:00Z', to: '2026-11-01T00:00:00Z', now: Date.parse('2026-11-29T00:00:00Z') });
  assert.equal(s.opening, 5000 + 4000 + 1500);
  assert.deepEqual([s.sold, s.loaded, s.redeemed, s.voided], [5500, 1000, 2000, 2500]);
  assert.equal(s.closing, 10500 + 5500 + 1000 - 2000 - 2500);
  const L1 = s.sites.find((x) => x.locationId === 'L1'), L2 = s.sites.find((x) => x.locationId === 'L2');
  assert.deepEqual([L1.sold, L1.loaded, L1.redeemed], [3000, 1000, 0]);
  assert.deepEqual([L2.sold, L2.redeemed], [2500, 2000], 'card a sold at L1 was spent at L2');
  assert.deepEqual(s.expired, { count: 1, amount: 1500 });
  assert.deepEqual(s.dormant, { count: 1, amount: 4000 }, 'card d not used for over 12 months');
  assert.equal(s.check, null, 'a past period has no check against today\'s balances');
});

test('a period ending now checks the ledger against the cards\' own balances', () => {
  const now = Date.parse('2026-11-29T00:00:00Z');
  const s = summariseGiftLedger({ tx: TX, cards: CARDS, from: '2026-11-01T00:00:00Z', to: '2026-11-29T00:00:00Z', now });
  assert.deepEqual(s.check, { cards: 3000 + 3500 + 4000 + 1500, ledger: 12000, ok: true });
  const off = summariseGiftLedger({ tx: TX, cards: [...CARDS, { id: 'x', status: 'active', balance_minor: 700 }], from: '2026-11-01T00:00:00Z', to: '2026-11-29T00:00:00Z', now });
  assert.equal(off.check.ok, false);
});

test('kinds, a bad period, and the CSV', () => {
  assert.equal(kindOf('ISSUE'), 'sold');
  assert.equal(kindOf('reverse_redeem'), 'other');
  assert.throws(() => summariseGiftLedger({ from: '2026-11-01', to: '2026-10-01' }), /Choose a period/);
  const s = summariseGiftLedger({ tx: TX, cards: CARDS, from: '2026-10-01T00:00:00Z', to: '2026-11-01T00:00:00Z', now: 0 });
  const csv = giftLedgerCsv(s, { siteName: (id) => ({ L1: 'Provo', L2: 'Sandy' }[id] || 'No site'), currency: 'USD' });
  assert.match(csv, /"Owed at the end","125.00"/);
  assert.match(csv, /"Sandy","25.00","0.00","20.00","0.00"/);
});
