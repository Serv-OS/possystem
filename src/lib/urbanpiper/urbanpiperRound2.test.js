/**
 * urbanpiperRound2.test.js: the mapper rules fixed or added in review round 2 (17 Dec 2026), on the
 * pure functions in supabase/functions/_shared/urbanpiper-map.ts. The same rules run end to end in
 * urbanpiperEdge.test.js.
 *   fault 3  tax the platform owes (liability_on aggregator) is the platform's money, not the venue's
 *   fault 6  an option on some units of a line splits the line (never 0.3333 of an option)
 *   contract customer fields (deliveryType, accessCode, cutlery, acceptBy, scheduledFor, replaces,
 *            autoAccepted), UP_CANCEL_REASONS, delivered, menu link resets and pickup prices
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  upOrderToQueueRow, upMoneyCheck, upStatusForAction, buildUpMenu, UP_CANCEL_REASONS, CANCEL_REASON_CODES,
  UP_ACCEPT_LIMIT_MINUTES,
} from '../../../supabase/functions/_shared/urbanpiper-map.ts';
import { buildChannelCloseFields, lineGross } from '../channelMoney.js';
import { menuInput } from './menuFixture.js';

const fixture = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const NO_DASH = /[–—]/;

test('fault 3: US sales tax the platform owes is the platform\'s money; only the venue\'s is booked', () => {
  // merchant liability (as sent): the tax is the venue's, on top, in the total
  const own = upOrderToQueueRow(fixture('hand_doordash_us_pickup.json'), { locationId: 'l', timeZone: 'America/Denver' });
  assert.equal(own.row.customer.addedTax, 3.27);
  assert.equal(own.row.customer.platformTax, undefined);
  assert.equal(own.row.total, 48.27);
  // the same order with the tax owed by DoorDash (a marketplace facilitator state)
  const p = fixture('hand_doordash_us_pickup.json');
  for (const it of p.order.items) for (const t of it.taxes) t.liability_on = 'aggregator';
  const agg = upOrderToQueueRow(p, { locationId: 'l', timeZone: 'America/Denver' });
  assert.equal(agg.row.customer.addedTax, undefined, 'no tax booked as the venue\'s');
  assert.equal(agg.row.customer.platformTax, 3.27);
  assert.equal(agg.row.total, 45, 'the platform\'s tax is out of the headline, like its delivery fee');
  assert.equal(agg.row.customer.paidAmount, 45);
  assert.equal(agg.row.customer.paid, true);
  assert.ok(upMoneyCheck(agg.row).ok);
  const f = buildChannelCloseFields(agg.row, { menuItems: [] });
  assert.equal(f.total, 45);
  assert.equal(f.taxAmount, null, 'no tax of the venue\'s is invented (no rates here)');
  // a split: part merchant, part aggregator
  const q = fixture('hand_doordash_us_pickup.json');
  q.order.items[1].taxes[0].liability_on = 'aggregator';   // 0.44 of 3.27
  const split = upOrderToQueueRow(q, { locationId: 'l' });
  assert.equal(split.row.customer.addedTax, 2.83);
  assert.equal(split.row.customer.platformTax, 0.44);
  assert.equal(split.row.total, 47.83);
  assert.ok(upMoneyCheck(split.row).ok);
});

test('fault 6: 3 Flat White with 1 Oat milk is 1 with Oat milk and 2 without, never a fraction or a penny out', () => {
  const p = fixture('hand_deliveroo_worked_example.json');
  p.order.items = [{
    merchant_id: 'item-flat-white', title: 'Flat White', price: 3.3, quantity: 3, total: 10.3,
    options_to_add: [{ merchant_id: 'item-oat-milk', title: 'Oat milk', price: 0.4, quantity: 1, group: { merchant_id: 'grp-milk', title: 'Milk' } }],
    options_to_remove: [], charges: [], taxes: [],
  }];
  p.order.details.order_subtotal = 10.3;
  p.order.details.order_total = 12.79;
  p.order.payment = [{ amount: 12.79, option: 'prepaid' }];
  const { row } = upOrderToQueueRow(p, { locationId: 'l' });
  assert.deepEqual(row.items.map((i) => [i.qty, i.mods.map((m) => [m.label, m.qty])]), [[1, [['Oat milk', 1]]], [2, []]]);
  for (const i of row.items) for (const m of i.mods) assert.ok(Number.isInteger(m.qty), 'whole options only');
  assert.equal(+row.items.reduce((s, i) => s + lineGross(i), 0).toFixed(2), 10.3);
  assert.equal(row.total, 10.3);
  assert.ok(upMoneyCheck(row).ok);
  // 4 lines with 6 shots: 2 lines of 2 shots and 2 of 1
  p.order.items[0] = { ...p.order.items[0], quantity: 4, total: 16.2, options_to_add: [{ merchant_id: 'o-shot', title: 'Extra shot', price: 0.5, quantity: 6, group: { merchant_id: 'grp-extras', title: 'Extras' } }] };
  const r2 = upOrderToQueueRow(p, { locationId: 'l' }).row;
  assert.deepEqual(r2.items.map((i) => [i.qty, i.mods[0]?.qty]), [[2, 2], [2, 1]]);
  assert.equal(+r2.items.reduce((s, i) => s + lineGross(i), 0).toFixed(2), 16.2);
  // an option on every unit is not split
  p.order.items[0] = { ...p.order.items[0], quantity: 2, total: 7.4, options_to_add: [{ merchant_id: 'item-oat-milk', title: 'Oat milk', price: 0.4, quantity: 2, group: { merchant_id: 'grp-milk', title: 'Milk' } }] };
  const r3 = upOrderToQueueRow(p, { locationId: 'l' }).row;
  assert.deepEqual(r3.items.map((i) => [i.qty, i.mods[0].qty]), [[2, 1]]);
});

test('contract: customer fields the POS reads (delivery type, access code, cutlery, accept by, scheduled, replaces, auto accept)', () => {
  const dr = upOrderToQueueRow(fixture('hand_deliveroo_worked_example.json'), { locationId: 'l' }).row.customer;
  assert.equal(dr.deliveryType, 'platform', 'the platform\'s rider');
  assert.equal(dr.accessCode, '123 456 789');
  assert.equal(dr.cutlery, false);
  assert.equal(dr.acceptBy, undefined, 'Deliveroo accepts on its tablet: no ServOS accept needed');
  assert.equal(dr.scheduledFor, undefined, 'asap');
  const ue = upOrderToQueueRow(fixture('hand_ubereats_self_delivery.json'), { locationId: 'l' }).row.customer;
  assert.equal(ue.deliveryType, 'self');
  const dd = fixture('hand_doordash_us_pickup.json');
  const ddc = upOrderToQueueRow(dd, { locationId: 'l' }).row.customer;
  assert.equal(ddc.deliveryType, 'pickup');
  assert.equal(ddc.cutlery, null, 'not said');
  assert.equal(ddc.acceptBy, new Date(dd.order.details.created + UP_ACCEPT_LIMIT_MINUTES.default * 60_000).toISOString());
  // auto accept: straight to prep, no accept countdown
  const auto = upOrderToQueueRow(dd, { locationId: 'l', autoAccept: { doordash: true } }).row;
  assert.equal(auto.status, 'prep');
  assert.equal(auto.customer.autoAccepted, true);
  assert.equal(auto.customer.acceptBy, undefined);
  // for later: wanted 3 hours after it was placed
  const later = fixture('hand_doordash_us_pickup.json');
  later.order.details.expected_pickup_time = later.order.details.created + 3 * 60 * 60_000;
  assert.equal(upOrderToQueueRow(later, { locationId: 'l' }).row.customer.scheduledFor, new Date(later.order.details.expected_pickup_time).toISOString());
  // an edited order names the one it replaces
  const ed = upOrderToQueueRow(fixture('hand_grubhub_edited_cash.json'), { locationId: 'l' }).row.customer;
  assert.equal(ed.replaces, 'UP-7700050');
});

test('contract: cancel reasons in plain English, delivered sends Dispatched then Completed for our own rider', () => {
  assert.ok(UP_CANCEL_REASONS.length >= 10);
  for (const r of UP_CANCEL_REASONS) {
    assert.ok(r.code && r.label);
    assert.ok(!NO_DASH.test(r.label) && !/\btill\b/i.test(r.label) && !/_/.test(r.label));
  }
  assert.deepEqual(CANCEL_REASON_CODES, UP_CANCEL_REASONS.map((r) => r.code));
  const link = { channel: 'ubereats', delivery_type: 'self', pushed_status: 'Food Ready' };
  assert.deepEqual(upStatusForAction('delivered', link).steps.map((s) => s.new_status), ['Dispatched', 'Completed']);
  assert.deepEqual(upStatusForAction('delivered', { ...link, pushed_status: 'Dispatched' }).steps.map((s) => s.new_status), ['Completed']);
  const rej = upStatusForAction('reject', { channel: 'doordash', delivery_type: 'pickup' }, null, { reasonCode: 'store_busy' });
  assert.deepEqual(rej.steps, [{ new_status: 'Cancelled', reason_code: 'store_busy' }]);
});

test('contract: master resets item and option group links; pickup prices; no hero picture warning; one servings line', () => {
  const items = menuInput().items.map((i) => (i.id === 'item-bacon-roll' ? { ...i, pricing: { base: 4.5, delivery: 4.5, collection: 4 } } : i));
  const { payload, warnings } = buildUpMenu(menuInput({ items }), { scope: 'master', platforms: ['deliveroo', 'ubereats'], alcoholCategoryIds: ['cat-bar'] });
  for (const it of payload.items) assert.equal(it.clear_option_groups, true);
  for (const g of payload.option_groups) assert.equal(g.clear_options, true);
  const roll = payload.items.find((i) => i.ref_id === 'item-bacon-roll');
  assert.deepEqual(roll.fulfillment_mode_prices, [{ fulfillment_mode: 'delivery', price: 4.5 }, { fulfillment_mode: 'pickup', price: 4 }]);
  assert.equal(payload.items.find((i) => i.ref_id === 'item-flat-white').fulfillment_mode_prices, undefined, 'no collection price of its own');
  assert.equal(warnings.filter((w) => w.code === 'deliveroo_hero').length, 0);
  assert.equal(warnings.filter((w) => w.code === 'deliveroo_nutrition').length, 1);
  const store = buildUpMenu(menuInput({ items }), { scope: 'store', platforms: ['ubereats'] }).payload;
  assert.deepEqual(store.items.find((i) => i.ref_id === 'item-bacon-roll').fulfillment_mode_prices, roll.fulfillment_mode_prices);
  assert.equal(store.items[0].clear_option_groups, undefined, 'links are master only');
  // the Back Office flush option reaches the master call
  const flushed = buildUpMenu(menuInput(), { scope: 'master', platforms: ['deliveroo'], flush: true }).payload;
  assert.equal(flushed.flush_items, true);
  // US sales tax on the master call (ST_P, title Sales Tax, as the docs ask)
  const us = buildUpMenu(menuInput(), { scope: 'master', platforms: ['doordash'], usSalesTax: { rate: 7.25 } }).payload;
  assert.deepEqual(us.taxes, [{ code: 'ST_P', title: 'Sales Tax', active: true, structure: { value: 7.25 }, item_ref_ids: ['all'] }]);
});

test('guide 9: ONE rule for an order for later: not asap, or wanted later than prep time plus 15 minutes', () => {
  const at = (minsAhead, prepEst, asap) => {
    const p = fixture('hand_doordash_us_pickup.json');
    p.order.details.expected_pickup_time = p.order.details.created + minsAhead * 60_000;
    p.order.details.prep_time = prepEst == null ? null : { estimated: prepEst, min: 0, max: 60, adjustable: true };
    if (asap != null) p.order.details.ext_platforms[0].extras = { deliver_asap: asap };
    const { row } = upOrderToQueueRow(p, { locationId: 'l', timeZone: 'America/Denver' });
    return { later: !!row.customer.scheduledFor, asap: row.is_asap, label: row.collection_time };
  };
  assert.deepEqual(at(20, 10, null), { later: false, asap: true, label: null }, '20 min ahead, 10 prep: within prep + 15');
  assert.equal(at(30, 10, null).later, true, '30 min ahead, 10 prep: for later (the old 60 minute rule said asap)');
  assert.equal(at(30, 10, null).asap, false, 'is_asap follows the same rule');
  assert.equal(at(25, null, null).later, false, 'no prep sent: 15 + 15');
  assert.equal(at(31, null, null).later, true);
  assert.equal(at(180, 10, true).later, false, 'review 4, D: deliver_asap true always wins');
  // a delivery order with no pickup time: the delivery time alone never makes an asap order scheduled
  const del = fixture('hand_deliveroo_worked_example.json');
  del.order.details.expected_pickup_time = null;
  del.order.details.delivery_datetime = del.order.details.created + 50 * 60_000;
  const r = upOrderToQueueRow(del, { locationId: 'l' }).row;
  assert.equal(r.customer.scheduledFor, undefined);
  assert.equal(r.is_asap, true);
  assert.equal(at(5, 10, false).later, true, 'the platform says not asap');
  const src = fs.readFileSync(new URL('../../../supabase/functions/_shared/urbanpiper-map.ts', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /FUTURE_ORDER_AFTER_MINUTES/);
});
