import { describe, it, expect } from 'vitest';
import { hallVenueMoney, buildHallVenueOrder, newHallRef } from './hallOrder.js';
import { toStoreRate } from '../venueTaxRates.js';

const std = toStoreRate({ id: 'std', name: 'Standard Rate', code: 'VAT20', rate: 0.2, type: 'inclusive', is_default: true, active: true, location_id: 'pizza' });
const usTax = toStoreRate({ id: 'us', name: 'Sales Tax', code: 'US', rate: 0.1, type: 'exclusive', is_default: true, active: true, location_id: 'tacos' });
const sched = { now: new Date('2026-12-19T12:00:00Z') };

describe('food hall: one venue share', () => {
  it('UK inclusive VAT: pays the menu price, VAT inside it', () => {
    const cart = [{ uid: 'a', itemId: 'p1', name: 'Margherita', price: 10, qty: 1, mods: [{ name: 'Extra cheese', price: 2 }], taxRateId: 'std' }];
    const m = hallVenueMoney({ cart, taxCtx: { taxRates: [std] }, scheduleCtx: sched });
    expect(m.totalMinor).toBe(1200);
    expect(m.remainingMinor).toBe(1200);
    expect(m.hasTaxConfig).toBe(true);
    const { order, check } = buildHallVenueOrder({ venue: 'pizza', money: m, cart, ref: 'FH-ABCDE-1', checkId: 'chk-1', customer: { name: 'Sam', phone: '', email: '' }, payId: 'PSP1', now: new Date('2026-12-19T12:00:00Z'), tz: 'Europe/London', hallRef: 'FH-ABCDE' });
    expect(order.total).toBe(12);
    expect(order.type).toBe('dine-in');
    expect(order.customer).toMatchObject({ paid: true, counter_collect: true, food_hall_ref: 'FH-ABCDE' });
    expect(order.collection_time).toBe('12:00');
    expect(order.items[0]).toMatchObject({ itemId: 'p1', status: 'sent', fired: true, course: 1 });
    expect(check.total).toBe(12);
    expect(check.status).toBe('paid');
    expect(check.tenders).toEqual([expect.objectContaining({ method: 'card', amount: 12 })]);
  });
  it('US added on sales tax is charged on top, as online ordering does', () => {
    const cart = [{ uid: 'b', itemId: 't1', name: 'Taco', price: 3, qty: 3, taxRateId: 'us' }];
    const m = hallVenueMoney({ cart, taxCtx: { taxRates: [usTax] }, scheduleCtx: sched });
    expect(m.totalMinor).toBe(990);   // $9.00 + 10% = $9.90
  });
  it('hall refs look like FH-XXXXX', () => {
    expect(newHallRef(() => 0)).toBe('FH-AAAAA');
    expect(newHallRef()).toMatch(/^FH-[A-Z2-9]{5}$/);
  });
});
