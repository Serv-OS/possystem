/**
 * urbanpiperOrder.test.js: an UrbanPiper order_placed payload to an order_queue row
 * (supabase/functions/_shared/urbanpiper-map.ts upOrderToQueueRow). Run: `node --test src/lib/urbanpiper/`.
 *
 * Fed with the docs' own Order Relay sample and hand built orders: the BUILD.md worked example
 * (Deliveroo, 11.50), a US DoorDash pickup with tax added on top, a UK Uber Eats order the venue
 * delivers itself, and an edited US cash order. Every one must pass the money check the POS books
 * channel sales by (src/lib/channelMoney.js).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  upOrderToQueueRow, upMoneyCheck, upChargeType, upTimeLabel, channelName, upOrderAck,
  UP_SOURCE, UP_PROVIDER, TABLET_ACCEPTED_PLATFORMS,
} from '../../../supabase/functions/_shared/urbanpiper-map.ts';
import { orderToQueueRow as hubriseOrderToQueueRow } from '../../../supabase/functions/_shared/hubrise-map.ts';
import { isDeliveryAppSource, deliveryProvider, channelCheckId } from '../../../supabase/functions/_shared/deliveryApp.js';
import { buildChannelCloseFields, lineGross } from '../channelMoney.js';

const fixture = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const ORDERS = {
  docs: { file: 'docs_order_placed.json', ctx: { timeZone: 'Asia/Kolkata' } },
  deliveroo: { file: 'hand_deliveroo_worked_example.json', ctx: { timeZone: 'Europe/London', phoneRegion: 'GB' } },
  doordash: { file: 'hand_doordash_us_pickup.json', ctx: { timeZone: 'America/Denver', phoneRegion: 'US' } },
  ubereats: { file: 'hand_ubereats_self_delivery.json', ctx: { timeZone: 'Europe/London', phoneRegion: 'GB' } },
  grubhub: { file: 'hand_grubhub_edited_cash.json', ctx: { timeZone: 'America/Denver', phoneRegion: 'US' } },
};
const map = (key, ctx = {}) => upOrderToQueueRow(fixture(ORDERS[key].file), { locationId: 'loc-ops-1', ...ORDERS[key].ctx, ...ctx });

test('every fixture passes the money check: lines incl options - discounts + delivery + service + tip (+ US tax) = total', () => {
  for (const key of Object.keys(ORDERS)) {
    for (const platformDiscountAs of ['discount', 'payment']) {
      const { row } = map(key, { platformDiscountAs });
      const check = upMoneyCheck(row);
      assert.ok(check.ok, `${key} (${platformDiscountAs}): gap ${check.gap}`);
      assert.equal(row.customer.moneyCheck, undefined, `${key}: no mismatch note`);
    }
  }
});

test('the money check is the one the POS books by: buildChannelCloseFields adds up to the headline total', () => {
  for (const key of Object.keys(ORDERS)) {
    const { row } = map(key);
    const f = buildChannelCloseFields(row, { menuItems: [] });
    const sum = +(f.subtotal - f.discountTotal + f.deliveryFee + f.service + f.tip + (row.customer.addedTax || 0)).toFixed(2);
    assert.equal(sum, f.total, `${key}: ${f.subtotal} - ${f.discountTotal} + ${f.deliveryFee} + ${f.service} + ${f.tip} + tax`);
    // and the lines are worked out the same way
    assert.equal(+row.items.reduce((s, it) => s + lineGross(it), 0).toFixed(2), f.subtotal);
  }
});

test('BUILD.md worked example: Deliveroo, 2 Flat White (one with Oat milk) and 1 Bacon roll, 11.50, tablet accepted', () => {
  const { row, link, voidRef } = map('deliveroo');
  assert.equal(row.ref, 'UP-7700001');
  assert.equal(row.source, 'delivery_app');
  assert.equal(row.location_id, 'loc-ops-1');
  assert.equal(row.type, 'delivery');
  assert.equal(row.total, 11.5, 'the venue\'s money: the 2.49 delivery is Deliveroo\'s');
  assert.deepEqual(row.items.map((i) => [i.name, i.qty, i.price, i.mods.map((m) => `${m.label} ${m.price}`)]), [
    ['Flat White', 1, 3.3, []],
    ['Flat White', 1, 3.3, ['Oat milk 0.4']],
    ['Bacon roll', 1, 4.5, []],
  ]);
  assert.equal(row.items[1].mods[0].itemId, 'item-oat-milk', 'the option maps back to our product');
  const c = row.customer;
  assert.equal(c.provider, 'urbanpiper');
  assert.equal(c.channel, 'Deliveroo');
  assert.equal(c.paid, true);
  assert.equal(c.paidAmount, 11.5);
  assert.equal(c.due, 0);
  assert.deepEqual(c.payments, [{ name: 'Paid online (Deliveroo)', ref: 'prepaid', amount: 11.5 }]);
  assert.equal(c.charges, undefined, 'no charge of ours');
  assert.deepEqual(c.platformCharges.map((x) => [x.name, x.amount]), [['Delivery Charge', 2.49]]);
  assert.equal(c.collectionCode, '4417', 'Deliveroo\'s own order code');
  assert.equal(c.phoneAccessCode, '123 456 789');
  assert.equal(c.phone, '+442030000000');
  assert.equal(c.taxes, undefined, 'UK orders carry no tax lines');
  assert.equal(c.addedTax, undefined);
  assert.equal(c.platformAccepted, true);
  assert.equal(row.status, 'prep', 'already accepted on the Deliveroo tablet: straight to the kitchen');
  assert.equal(row.is_asap, true);
  assert.equal(row.collection_time, null);
  assert.equal(c.expectedTime, new Date(Date.UTC(2026, 11, 17, 12, 15)).toISOString(), 'rider pickup time');
  assert.equal(link.up_order_id, 7700001);
  assert.equal(link.store_ref, 'loc-0001', 'the venue is found by merchant_ref_id');
  assert.equal(link.channel, 'deliveroo');
  assert.equal(link.delivery_type, 'partner');
  assert.equal(voidRef, null);
  // the neutral delivery app helper reads it as an UrbanPiper delivery app order
  assert.ok(isDeliveryAppSource(row.source));
  assert.equal(deliveryProvider(row), 'urbanpiper');
  assert.equal(channelCheckId(row), 'chk-up-UP-7700001');
  assert.deepEqual(upOrderAck(7700001), { order_ref_id: 'UP-7700001' });
});

test('the row has exactly the columns hubrise-ingest writes (QueueSync safe set); everything else rides in customer', () => {
  const SAFE = ['ref', 'location_id', 'type', 'customer', 'items', 'total', 'status', 'source', 'is_asap', 'collection_time', 'created_at'];
  for (const key of Object.keys(ORDERS)) assert.deepEqual(Object.keys(map(key).row).sort(), [...SAFE].sort(), key);
  // the HubRise row, minus its top level paid (hubrise-ingest never writes it), has the same columns
  const hr = hubriseOrderToQueueRow({ id: 'x1', total: '1.00 GBP', items: [], payments: [], customer: {}, service_type: 'delivery' }, { locationId: 'l' }).row;
  assert.deepEqual(Object.keys(hr).filter((k) => k !== 'paid').sort(), [...SAFE].sort());
  // and every customer key HubRise decoded is decoded here too (bar its own ids)
  const up = map('ubereats').row.customer;
  for (const k of Object.keys(hubriseOrderToQueueRow({ id: 'x1', total: '1.00 GBP', items: [], payments: [{ name: 'p', amount: '1.00 GBP' }], charges: [{ name: 'Delivery', price: '1.00 GBP' }], discounts: [{ name: 'd', price_off: '1.00 GBP' }], customer: {}, service_type: 'delivery' }, { locationId: 'l' }).row.customer)) {
    if (/^hubrise_/.test(k)) continue;
    assert.ok(k in up, `customer.${k}`);
  }
  // line shape
  const line = map('ubereats').row.items[0];
  assert.deepEqual(Object.keys(line).sort(), ['dealLabel', 'itemId', 'mods', 'name', 'notes', 'price', 'qty']);
});

test('US DoorDash pickup: our size group becomes the line, tax added on top is kept and counted', () => {
  const { row, link } = map('doordash');
  assert.equal(row.type, 'collection');
  assert.equal(row.customer.serviceType, 'collection');
  assert.equal(row.customer.deliveryType, 'pickup');
  assert.equal(row.customer.address, null);
  const pizza = row.items[0];
  assert.equal(pizza.itemId, 'item-pizza-lg', 'the size row is the product the kitchen and tax read');
  assert.equal(pizza.name, 'Pepperoni Pizza (Large)');
  assert.equal(pizza.qty, 2);
  assert.equal(pizza.price, 18);
  assert.deepEqual(pizza.mods.map((m) => [m.label, m.qty, m.price]), [['Extra cheese', 1, 1.5]], 'quantity 2 on a line of 2 is one each');
  assert.equal(pizza.notes, 'Well done');
  assert.equal(row.customer.addedTax, 3.27);
  assert.deepEqual(row.customer.taxes, [{ name: 'Sales Tax', rate: 7.25, amount: 3.27, liability: 'merchant' }]);
  assert.equal(row.total, 48.27);
  assert.equal(row.customer.paid, true);
  assert.equal(row.customer.phone, '+18015550134');
  assert.equal(row.customer.channel, 'DoorDash');
  assert.equal(row.status, 'received', 'DoorDash orders are accepted in ServOS');
  assert.equal(row.customer.platformAccepted, false);
  assert.equal(link.prep_adjustable, true);
  assert.equal(upMoneyCheck(row).lines, 45);
});

test('UK Uber Eats delivered by the venue: delivery, tip and service charge are ours; the discount split by who pays', () => {
  const { row } = map('ubereats');
  const c = row.customer;
  assert.deepEqual(c.charges.map((x) => [x.name, x.kind, x.amount]), [['Delivery Charge', 'delivery', 1.99], ['Driver Tip', 'tip', 1], ['Service Charge', 'service', 0.5]]);
  assert.equal(c.platformCharges, undefined);
  assert.deepEqual(c.discounts.map((d) => [d.amount, d.fundedBy]), [[2.5, 'merchant'], [1.5, 'platform']]);
  assert.equal(c.merchantDiscount, 2.5, 'discount minus total_external_discount');
  assert.equal(c.platformDiscount, 1.5);
  assert.equal(c.merchantPayable, 21.39, 'order total plus what the platform pays back');
  assert.equal(row.total, 19.89);
  // the closed check books delivery, tip and service in their own places
  const f = buildChannelCloseFields(row, { menuItems: [] });
  assert.equal(f.deliveryFee, 1.99); assert.equal(f.tip, 1); assert.equal(f.service, 0.5); assert.equal(f.discountTotal, 4);
  // the address
  assert.equal(c.address.line1, '12 Sample Road');
  assert.equal(c.address.line2, 'Flat 3, Blue door');
  assert.equal(c.address.postcode, 'HD1 1AA');
  assert.deepEqual(c.address.gps, { lat: 53.65, lng: -1.78 });
  assert.equal(c.deliveryType, 'self');
  assert.equal(c.notes, 'No cutlery');
  assert.equal(row.status, 'received');
});

test('platform funded discount booked as a payment by the platform (the other choice): total is what the venue is owed', () => {
  const { row } = map('ubereats', { platformDiscountAs: 'payment' });
  assert.equal(row.total, 21.39);
  assert.deepEqual(row.customer.discounts.map((d) => d.amount), [2.5]);
  assert.deepEqual(row.customer.payments.map((p) => [p.name, p.amount]), [['Paid online (Uber Eats)', 19.89], ['Offer paid by Uber Eats', 1.5]]);
  assert.equal(row.customer.paid, true);
  assert.equal(row.customer.due, 0);
});

test('an ingredient taken off reads "No X", removed, never priced; an option on a line of 2 is one each', () => {
  const wrap = map('ubereats').row.items[0];
  const no = wrap.mods.find((m) => m.removed);
  assert.deepEqual([no.label, no.removed, no.price, no.groupLabel], ['No Onion', true, 0, 'Salad']);
  const halloumi = wrap.mods.find((m) => m.label === 'Halloumi');
  assert.equal(halloumi.qty, 1);
  assert.equal(halloumi.lineQty, 2);
  assert.equal(halloumi.itemId, 'opt-halloumi');
});

test('an item UrbanPiper could not map (merchant_id -1) keeps its name with no item id, as a HubRise unknown sku', () => {
  const fries = map('ubereats').row.items[1];
  assert.equal(fries.itemId, null);
  assert.equal(fries.name, 'Seasoned Fries');
  assert.equal(fries.price, 3);
  // the closed check still books VAT on it, at the venue default (channelMoney's not on the menu path)
  const f = buildChannelCloseFields(map('ubereats').row, { menuItems: [], taxRates: [{ id: 'std', rate: 0.2, is_default: true }] });
  assert.ok(f.taxBreakdown);
});

test('an edited order names the order it replaces; cash at the counter is due, never assumed paid', () => {
  const { row, voidRef, link } = map('grubhub');
  assert.equal(voidRef, 'UP-7700050');
  assert.equal(link.modified_from, 'UP-7700050');
  assert.equal(row.customer.modifiedFrom, 'UP-7700050');
  assert.equal(row.customer.paid, false);
  assert.equal(row.customer.due, 12);
  assert.equal(row.customer.paidAmount, 0);
  assert.equal(row.customer.name, 'Grubhub customer');
  assert.equal(row.items[0].mods[0].qty, 1, 'an option with no quantity is one per item');
  // a scheduled pickup three hours on: a store local time label
  assert.equal(row.is_asap, false);
  assert.equal(row.collection_time, '08:00');
});

test('the docs\' own sample: lines, discounts by funder, charges by kind, the venue\'s tax, the platform\'s tax and rider fee apart', () => {
  const { row, link } = map('docs');
  const c = row.customer;
  assert.equal(upMoneyCheck(row).lines, 645, 'order_subtotal');
  assert.deepEqual(row.items[0].mods.map((m) => [m.label, m.qty, m.price]), [['Small', 1, 200], ['Cheese', 2, 50]], 'a variant group not of ours stays an option');
  assert.deepEqual(c.discounts.map((d) => [d.ref, d.amount, d.fundedBy]), [['GOLD', 80, 'merchant'], [null, 20, 'platform']]);
  assert.equal(c.merchantDiscount, 80);
  // 30.25 of tax: 28.74 is owed by the platform (liability_on aggregator) and kept out of our total,
  // only the venue's 1.51 (liability_on merchant) is booked as added tax (review fault 3)
  assert.equal(c.addedTax, 1.51);
  assert.equal(c.platformTax, 28.74);
  assert.deepEqual(c.platformCharges.map((x) => [x.name, x.amount]), [['Delivery Charge', 10]], 'a partner rider order: the delivery fee is the platform\'s');
  assert.deepEqual(c.charges.map((x) => [x.name, x.type, x.level]), [
    ['Restaurant Packaging Charges', 'packaging', 'order'], ['Surcharge', 'surcharge', 'order'],
    ['Restaurant Packaging Charges', 'packaging', 'item'], ['Deposit Charge', 'deposit', 'item'],
  ]);
  assert.equal(row.total, 586.51, '625.25 less the platform\'s rider fee 10 and its tax 28.74');
  assert.ok(upMoneyCheck(row).ok);
  assert.equal(c.paid, false, 'part cash');
  assert.deepEqual(c.payments.map((p) => p.ref), ['wallet_credit']);
  assert.equal(c.collectionCode, '1761488418');
  assert.equal(c.orderOtp, '9337');
  assert.equal(c.pickupCode, '2');
  assert.equal(c.cutlery, false);
  assert.equal(c.coupon, 'WELCOMEBACK');
  assert.deepEqual(c.prepTime, { estimated: 10, min: 0, max: 70, adjustable: true, acceptable: null });
  assert.equal(c.channel, 'Zomato');
  assert.equal(link.biz_id, 324255235);
  // with the partner fee kept as ours instead, the total is the docs' order_total less the platform's tax
  const own = map('docs', { partnerFeesArePlatformMoney: false });
  assert.equal(own.row.total, 596.51);
  assert.ok(upMoneyCheck(own.row).ok);
});

test('an order that arrives already acknowledged (a replay after an outage) keeps its state', () => {
  const p = fixture(ORDERS.doordash.file);
  p.order.details.order_state = 'Food Ready';
  assert.equal(upOrderToQueueRow(p, { locationId: 'l' }).row.status, 'ready');
  p.order.details.order_state = 'Cancelled';
  assert.equal(upOrderToQueueRow(p, { locationId: 'l' }).row.status, 'cancelled');
});

test('platform_accepts on the connection overrides the tablet default per channel', () => {
  assert.deepEqual([...TABLET_ACCEPTED_PLATFORMS], ['deliveroo', 'justeat']);
  assert.equal(map('deliveroo', { platformAccepts: { deliveroo: false } }).row.status, 'received');
  assert.equal(map('doordash', { platformAccepts: { doordash: true } }).row.status, 'prep');
});

test('no payment lines: never paid; an unknown payment option is never counted as paid', () => {
  const p = fixture(ORDERS.deliveroo.file);
  p.order.payment = [];
  const a = upOrderToQueueRow(p, { locationId: 'l' }).row.customer;
  assert.equal(a.paid, false); assert.equal(a.due, 11.5);
  p.order.payment = [{ option: 'something_new', amount: 13.99 }];
  const b = upOrderToQueueRow(p, { locationId: 'l' }).row.customer;
  assert.equal(b.paid, false);
  assert.deepEqual(b.unknownPayments, [{ option: 'something_new', amount: 13.99 }]);
});

test('an order whose figures do not add up keeps the platform total and is flagged', () => {
  const p = fixture(ORDERS.deliveroo.file);
  p.order.details.order_total = 15.0;
  const { row } = upOrderToQueueRow(p, { locationId: 'l' });
  assert.equal(row.total, 12.51);
  assert.deepEqual(row.customer.moneyCheck, { ok: false, gap: 1.01 });
});

test('charge titles from the docs map to the kinds channelMoney books', () => {
  const t = (s) => upChargeType(s);
  assert.equal(t('Delivery Charge'), 'delivery');
  assert.equal(t('Driver Tip'), 'tip');
  assert.equal(t('Service Charge'), 'service');
  assert.equal(t('Packaging Charge'), 'packaging');
  assert.equal(t('Restaurant Packaging Charge'), 'packaging');
  assert.equal(t('Surcharge'), 'surcharge');
  assert.equal(t('Deposit Charge'), 'deposit');
  assert.equal(t('Other Charges'), 'other');
});

test('channel names and store local time labels', () => {
  assert.equal(channelName('deliveroo'), 'Deliveroo');
  assert.equal(channelName('ubereats'), 'Uber Eats');
  assert.equal(channelName('justeat'), 'Just Eat');
  assert.equal(channelName('doordash'), 'DoorDash');
  assert.equal(channelName('grubhub'), 'Grubhub');
  assert.equal(channelName('hungry_panda'), 'Hungry Panda');
  assert.equal(channelName(''), 'Delivery app');
  const noonUtc = Date.UTC(2026, 6, 1, 12, 0);
  assert.equal(upTimeLabel(noonUtc, 'Europe/London'), '13:00', 'summer time');
  assert.equal(upTimeLabel(noonUtc, 'America/Denver'), '06:00');
  assert.equal(upTimeLabel(Date.UTC(2026, 6, 2, 9, 30), 'Europe/London', noonUtc), '02/07 10:30', 'another day carries its date');
  assert.equal(upTimeLabel(null, 'Europe/London'), null);
  assert.equal(UP_SOURCE, 'delivery_app');
  assert.equal(UP_PROVIDER, 'urbanpiper');
});
