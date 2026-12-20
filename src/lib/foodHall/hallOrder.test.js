import test from 'node:test';
import assert from 'node:assert/strict';
import { hallVenueMoney, buildHallVenueOrder, newHallRef, hallGiftShares, hallTableNumber } from './hallOrder.js';
import { toStoreRate } from '../venueTaxRates.js';
import { buildScheduleCtx } from '../scheduleCtx.js';

const std = toStoreRate({ id: 'std', name: 'Standard Rate', code: 'VAT20', rate: 0.2, type: 'inclusive', is_default: true, active: true, location_id: 'pizza' });
const usTax = toStoreRate({ id: 'us', name: 'Sales Tax', code: 'US', rate: 0.1, type: 'exclusive', is_default: true, active: true, location_id: 'tacos' });
const sched = buildScheduleCtx('Europe/London');

test('food hall share, UK inclusive VAT: pays the menu price, VAT inside it', () => {
  const cart = [{ uid: 'a', itemId: 'p1', name: 'Margherita', price: 10, qty: 1, mods: [{ name: 'Extra cheese', price: 2 }], taxRateId: 'std' }];
  const m = hallVenueMoney({ cart, taxCtx: { taxRates: [std] }, scheduleCtx: sched });
  assert.equal(m.totalMinor, 1200);
  assert.equal(m.remainingMinor, 1200);
  assert.equal(m.hasTaxConfig, true);
  const { order, check } = buildHallVenueOrder({ venue: 'pizza', money: m, cart, ref: 'FH-ABCDE-1', checkId: 'chk-1', customer: { name: 'Sam', phone: '', email: '' }, payId: 'PSP1', now: new Date('2026-12-19T12:00:00Z'), tz: 'Europe/London', prepMin: 15, hallRef: 'FH-ABCDE' });
  assert.equal(order.total, 12);
  assert.equal(order.type, 'dine-in');
  assert.equal(order.customer.paid, true);
  assert.equal(order.customer.counter_collect, true);
  assert.equal(order.customer.food_hall_ref, 'FH-ABCDE');
  assert.equal(order.collection_time, '12:15');
  assert.equal(order.sent_at, '2026-12-19T12:00:00.000Z');
  assert.equal(order.items[0].itemId, 'p1');
  assert.equal(order.items[0].status, 'sent');
  assert.equal(check.total, 12);
  assert.equal(check.status, 'paid');
  assert.equal(check.tenders.length, 1);
  assert.equal(check.tenders[0].method, 'card');
  assert.equal(check.tenders[0].amount, 12);
});

test('food hall share, US added on sales tax is charged on top, as online ordering does', () => {
  const cart = [{ uid: 'b', itemId: 't1', name: 'Taco', price: 3, qty: 3, taxRateId: 'us' }];
  const m = hallVenueMoney({ cart, taxCtx: { taxRates: [usTax] }, scheduleCtx: sched });
  assert.equal(m.totalMinor, 990);   // $9.00 + 10% = $9.90
});

test('hall refs look like FH-XXXXX', () => {
  assert.equal(newHallRef(() => 0), 'FH-AAAAA');
  assert.match(newHallRef(), /^FH-[A-Z2-9]{5}$/);
});

test('gift over the hall basket: shared 4/3/3 on 12/9/9, pennies fair, never more than a counter', () => {
  assert.deepEqual(hallGiftShares(1000, [1200, 900, 900]), [400, 300, 300]);
  assert.deepEqual(hallGiftShares(100, [33, 33, 34]), [33, 33, 34]);
  assert.deepEqual(hallGiftShares(5, [1, 1, 1000]), [1, 0, 4]);   // the server gives the same
  assert.deepEqual(hallGiftShares(3000, [1200, 900, 900]), [1200, 900, 900]);
  assert.deepEqual(hallGiftShares(1, [1, 1]), [1, 0]);
});

test('a venue order paid part gift, part card: two tenders, gift record for refunds', () => {
  const cart = [{ uid: 'a', itemId: 'p1', name: 'Margherita', price: 12, qty: 1, taxRateId: 'std' }];
  const m = hallVenueMoney({ cart, taxCtx: { taxRates: [std] }, scheduleCtx: sched });
  const gift = { minor: 400, card_id: 'G1', code_last4: 'ABCD', idempotency_key: 'giftcommit:fh-FH-ABCDE:G1' };
  const { order, check } = buildHallVenueOrder({ venue: 'pizza', money: m, cart, ref: 'FH-ABCDE-1', checkId: 'chk-1', customer: { name: 'Sam' }, payId: 'PSP1', now: new Date('2026-12-19T12:00:00Z'), hallRef: 'FH-ABCDE', gift });
  assert.equal(check.total, 12);
  assert.deepEqual(check.tenders.map((t) => [t.method, t.amount]), [['gift_card', 4], ['card', 8]]);
  assert.equal(check.gift_card.applied, 400);
  assert.equal(check.gift_card.idempotency_key, 'giftcommit:fh-FH-ABCDE:G1');
  assert.equal(check.payment_intents[0].amountMinor, 800);
  assert.equal(order.payment_method, 'card');
  const all = buildHallVenueOrder({ venue: 'pizza', money: m, cart, ref: 'FH-ABCDE-1', checkId: 'chk-1', customer: { name: 'Sam' }, payId: null, now: new Date(), hallRef: 'FH-ABCDE', gift: { ...gift, minor: 1200 } });
  assert.deepEqual(all.check.tenders.map((t) => t.method), ['gift_card']);
  assert.equal(all.check.payment_intents, null);
  assert.equal(all.order.payment_method, 'gift_card');
});

test('5.12.330: to the table carries the table to each kitchen; collect stays counter collect', () => {
  const cart = [{ uid: 'a', itemId: 'p1', name: 'Margherita', price: 12, qty: 1, taxRateId: 'std' }];
  const m = hallVenueMoney({ cart, taxCtx: { taxRates: [std] }, scheduleCtx: sched });
  const base = { venue: 'pizza', money: m, cart, ref: 'FH-ABCDE-1', checkId: 'chk-1', customer: { name: 'Sam' }, payId: 'PSP1', now: new Date('2026-12-19T12:00:00Z'), hallRef: 'FH-ABCDE' };
  const t = buildHallVenueOrder({ ...base, table: ' Table 12 ' });
  assert.equal(t.order.customer.counter_collect, false);
  assert.equal(t.order.customer.tableLabel, '12');
  assert.equal(t.order.customer.food_hall_table, true);
  assert.equal(t.check.table_label, 'Table 12');
  const c = buildHallVenueOrder({ ...base, table: '' });
  assert.equal(c.order.customer.counter_collect, true);
  assert.equal(c.order.customer.tableLabel, undefined);
  assert.equal(c.order.customer.food_hall_table, undefined);
  assert.equal(c.check.table_label, 'Online FH-ABCDE-1');
  assert.equal(hallTableNumber('table   4B'), '4B');
  assert.equal(hallTableNumber(null), '');
  assert.equal(hallTableNumber('x'.repeat(40)).length, 12);
});
