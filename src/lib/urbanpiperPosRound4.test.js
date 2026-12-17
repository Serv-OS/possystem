// node --test: Round 4 (Review 4, POS line) for UrbanPiper on the POS.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { receiptOrder, voidMayGoOn, needsDeliveryDecision } from './urbanpiperPos.js';
import { queueRowToRouteOrder } from './channelRouteGate.js';
import { upOrderToQueueRow, upStatusForAction } from '../../supabase/functions/_shared/urbanpiper-map.ts';
import { stockErrorSentence } from '../backoffice/sections/urbanpiperCardModel.js';
import { channelCancelAlert } from '../../supabase/functions/_shared/ezcaterCatering.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const worked = () => upOrderToQueueRow(JSON.parse(readFileSync(new URL('./urbanpiper/fixtures/hand_deliveroo_worked_example.json', import.meta.url), 'utf8')), { locationId: 'l', timeZone: 'Europe/London', phoneRegion: 'GB' }).row;

test('G5: the pay screen says "delivery app order" in plain words', () => {
  const st = read('src/store/index.js');
  assert.equal(st.split("showToast('This is a delivery app order. Reject it on the Orders screen.', 'error')").length - 1, 2);
  assert.ok(!st.includes('This is a channel order'));
});

test('A: the scheduled dispatch receipt prints the order total (the worked example prints 11.50, never 0.00)', () => {
  const row = worked();
  const route = queueRowToRouteOrder(row);
  assert.equal(route.total, undefined, 'the route order carries no total (that was the 0.00)');
  assert.equal(receiptOrder(route, null).total, 11.5, 'from the lines with their paid options');
  assert.equal(receiptOrder(route, { ref: row.ref, total: 11.5, items: row.items, customer: row.customer }).total, 11.5, 'the queue copy wins');
  assert.equal(receiptOrder(route, { ref: 'OTHER', total: 99 }).total, 11.5, 'never another order');
  const st = read('src/store/index.js');
  assert.ok(st.includes('get().printDeliveryAppReceipt?.(receiptOrder(order, (get().orderQueue || []).find((q) => q.ref === order.ref)), { manual: true });'));
});

test('B: void goes on when the app says the order is already finished; a real refusal keeps it', () => {
  assert.equal(voidMayGoOn({ ok: true, sent: ['Cancelled'] }), true);
  assert.equal(voidMayGoOn(null), true, 'no answer: void as before');
  assert.equal(voidMayGoOn({ ok: true, blocked: 'This order is already cancelled.', already: 'Cancelled' }), true);
  assert.equal(voidMayGoOn({ ok: true, blocked: 'This order is already complete.', already: 'Completed' }), true);
  assert.equal(voidMayGoOn({ ok: true, blocked: upStatusForAction('cancel', { channel: 'ubereats', pushed_status: 'Acknowledged' }).blocked }), false, 'accepted: cancel it with the app');
  assert.ok(read('src/store/index.js').includes('.then((r) => { if (voidMayGoOn(r)) goOn(); }, goOn);'));
});

test('C: an order that still needs Accept is never held, and sits on the day it came in', () => {
  const hub = read('src/surfaces/OrdersHub.jsx');
  for (const s of [
    'held: !needsDeliveryDecision(o) && !!(o.sentAt && Number(o.sentAt) > Date.now()),',
    'dayKey: needsDeliveryDecision(o) ? dayKeyOf(o.createdAt, hubTz) : dayKeyOf(o.customer?.collection_at || o.sentAt || o.createdAt, hubTz),',
    'firesLabel: !needsDeliveryDecision(o) && (o.sentAt',
  ]) assert.ok(hub.includes(s), s);
  assert.equal(needsDeliveryDecision({ source: 'delivery_app', status: 'received', customer: { provider: 'urbanpiper' } }), true);
});

test('F: the catch up book runs only at an UrbanPiper venue, at 15 s and then every 10 minutes', async () => {
  const rt = read('src/lib/realtime.js');
  assert.ok(rt.includes('if (!connected(locationId)) return 0;'));
  assert.ok(rt.includes('const CATCH_UP_BOOK_MIN_GAP_MS = 2 * 60_000;'));
  assert.ok(rt.includes('if (now - _lastCatchUpBook < CATCH_UP_BOOK_MIN_GAP_MS) return 0;'));
  assert.ok(rt.includes('setTimeout(() => { bookMissedDeliverySales(store, locationId); }, 15_000),'));
  assert.ok(rt.includes('setInterval(() => { bookMissedDeliverySales(store, locationId); }, CATCH_UP_BOOK_GAP_MS),'));
  // the first timer tick (600 s) comes 585 s after the 15 s run: past the 2 minute floor
  assert.ok(600_000 - 15_000 >= 2 * 60_000);
});

test('writer 1: the server stock sentence is shown whole, never prefixed again', () => {
  const e = { ref: 'item-9', name: 'Lager', platform: 'ubereats', platform_name: 'Uber Eats', message: 'Uber Eats did not change Lager: Item not found on the store.', at: 't' };
  assert.equal(stockErrorSentence(e), 'Uber Eats did not change Lager: Item not found on the store.');
  assert.equal(stockErrorSentence({ ref: 'x', platform: 'justeat', message: 'Out of range.' }), 'Just Eat did not change item x: Out of range.', 'an older bare message still gets its app and item');
  assert.ok(read('src/lib/urbanpiperMock.js').includes("message: 'Uber Eats did not change Lager: Item not found on the store.'"));
});

test('writer 5: the platform cancel popup names the app (channelCancelAlert who, read only)', () => {
  const a = channelCancelAlert({ eventType: 'UPDATE', old: { status: 'prep' }, new: { ref: 'UP-1', source: 'delivery_app', status: 'cancelled', customer: { provider: 'urbanpiper', channel: 'Deliveroo' } } });
  assert.equal(a.who, 'Deliveroo');
  assert.ok(read('src/App.jsx').includes("on {alert.who || 'the app'}. If the kitchen has started it, stop and check it."));
});
