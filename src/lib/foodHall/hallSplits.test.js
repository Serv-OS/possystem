import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hallCommission, buildHallSplits, buildHallRefundSplits } from '../../../supabase/functions/_shared/foodHallSplits.js';

const tier = { percent: 1.5, fixed_pence: 10 };

test('fee: percent plus pence, never more than the amount', () => {
  assert.equal(hallCommission(1200, tier), 28);      // 18 + 10
  assert.equal(hallCommission(5, tier), 5);
  assert.equal(hallCommission(1200, null), 0);
});

test('3 counters: each gets its share less its own fee, the sum is the capture', () => {
  const r = buildHallSplits({ hallRef: 'FH-ABCDE', venues: [
    { location_id: 'p', name: 'Pizza', amount_minor: 1200, balance_account_id: 'BA_P', tier },
    { location_id: 'b', name: 'Burgers', amount_minor: 900, balance_account_id: 'BA_B', tier: { percent: 2, fixed_pence: null } },
  ] });
  assert.equal(r.ok, true);
  assert.equal(r.captureMinor, 2100);
  assert.deepEqual(r.splits.map((s) => [s.type, s.account || null, s.amount.value]), [
    ['BalanceAccount', 'BA_P', 1172], ['Commission', null, 28], ['BalanceAccount', 'BA_B', 882], ['Commission', null, 18]]);
  assert.equal(r.splits.reduce((a, s) => a + s.amount.value, 0), 2100);
});

test('a counter with no card account is paid to the hall, never left with ServOS', () => {
  const r = buildHallSplits({ hallRef: 'FH-1', hallBalanceAccountId: 'BA_H', venues: [{ location_id: 'x', amount_minor: 500, balance_account_id: null, tier: null }] });
  assert.equal(r.ok, true);
  assert.deepEqual(r.fallback, ['x']);
  assert.equal(r.splits[0].account, 'BA_H');
  const none = buildHallSplits({ hallRef: 'FH-1', venues: [{ location_id: 'x', amount_minor: 500 }] });
  assert.equal(none.ok, false);
});

test('refund comes back in the same ratio, from that counter only, never more than its share', () => {
  const share = { location_id: 'p', amount_minor: 1200, fee_minor: 28, net_minor: 1172, account: 'BA_P' };
  const s = buildHallRefundSplits({ reference: 'rf1', amountMinor: 600, share });
  assert.deepEqual(s.map((x) => [x.type, x.amount.value]), [['BalanceAccount', 586], ['Commission', 14]]);
  assert.equal(buildHallRefundSplits({ reference: 'rf1', amountMinor: 1300, share }), null);
});

import { giftOwed, splitCardSpends } from '../../../supabase/functions/_shared/foodHallSplits.js';

test('gift money owed: gift account share, other counter, hall, never from itself', () => {
  const sale = { net_minor: 4850, face_minor: 5000 };   // £50 card, £1.50 fee
  const r = giftOwed({ venueIds: ['p', 't'], spends: [
    { venue: 'p', amount_minor: 1000, sold_at: 'hall', sale },          // 970 from the gift account
    { venue: 'p', amount_minor: 100, sold_at: null, sale: null },       // imported: the hall pays 100
    { venue: 't', amount_minor: 300, sold_at: 'p', sale: null },        // sold at pizza: pizza pays
    { venue: 't', amount_minor: 250, sold_at: 't', sale: null },        // its own card: nothing
    { venue: 'p', amount_minor: -500, sold_at: 'hall', sale },          // given back: -485
    { venue: 'x', amount_minor: 999, sold_at: 'hall', sale: null },     // not in the hall
  ] });
  assert.deepEqual(r, [
    { venue: 'p', source: 'hall', amount_minor: 100 },
    { venue: 'p', source: 'hall_gift', amount_minor: 485 },
    { venue: 't', source: 'venue:p', amount_minor: 300 },
  ]);
  assert.deepEqual(giftOwed({ venueIds: ['p'], spends: [{ venue: 'p', amount_minor: -200, sold_at: 'hall', sale: null }] }),
    [{ venue: 'p', source: 'hall', amount_minor: -200 }]);
  // Spent in pieces, never more than reached the gift account.
  const pieces = Array.from({ length: 7 }, () => ({ venue: 'p', amount_minor: 714, sold_at: 'hall', sale }));
  const moved = giftOwed({ venueIds: ['p'], spends: pieces })[0].amount_minor;
  assert.ok(moved <= Math.floor((7 * 714 * 4850) / 5000));
});

test('a topped up hall card: only its first face value is drawn from the gift account, pennies never past net', () => {
  // £50 card sold at the hall (£48.50 reached the gift account), then £100 loaded at pizza.
  const out = splitCardSpends([{ venue: 't', amount_minor: 15000 }], { face: 5000, net: 4850, loadSource: 'venue:p' });
  assert.deepEqual(out, [{ venue: 't', amount_minor: 4850, source: 'hall_gift' }, { venue: 't', amount_minor: 10000, source: 'venue:p' }]);
  // Many small spends and refunds never draw more than net in all.
  const rows = [];
  for (let i = 0; i < 30; i += 1) rows.push({ venue: 't', amount_minor: 333 }, { venue: 't', amount_minor: -111 });
  const drawn = splitCardSpends(rows, { face: 5000, net: 4850 }).filter((x) => x.source === 'hall_gift').reduce((a, x) => a + x.amount_minor, 0);
  assert.ok(drawn <= 4850 && drawn === Math.floor((Math.min(30 * 222, 5000) * 4850) / 5000));
  // A refund after going past face takes back the loaded part first.
  const back = splitCardSpends([{ venue: 't', amount_minor: -1000 }], { face: 5000, net: 4850, prior: 5500, loadSource: 'hall' });
  assert.deepEqual(back, [{ venue: 't', amount_minor: -485, source: 'hall_gift' }, { venue: 't', amount_minor: -500, source: 'hall' }]);
});
