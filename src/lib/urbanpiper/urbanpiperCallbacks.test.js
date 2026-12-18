/**
 * urbanpiperCallbacks.test.js: every webhook UrbanPiper sends us, fed the docs' own samples
 * (supabase/functions/_shared/urbanpiper-map.ts parse*). Run: `node --test "src/lib/urbanpiper/*.test.js"`.
 *
 * One webhook URL takes every event; the X-UPR-Event-Type header (a number) says which.
 * The item and option toggle callbacks have different shapes.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  parseUpWebhook, upEventType, parseOrderPlaced, parseRiderStatusUpdate, parseInventoryUpdate, parseStoreCreation,
  parseStoreAction, parseItemStateToggle, parseOptionStateToggle, parseHubMenuPublish, parseWebhookRetry,
  UP_EVENT_CODES, UP_WEBHOOK_EVENTS,
} from '../../../supabase/functions/_shared/urbanpiper-map.ts';

const fixture = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));

test('event header codes from the docs route to the right parser', () => {
  assert.equal(upEventType('18'), 'order_placed');
  assert.equal(upEventType(60008), 'order_status_update');
  assert.equal(upEventType('60012'), 'rider_status_update');
  assert.equal(upEventType('60013'), 'inventory_update');
  assert.equal(upEventType('60014'), 'store_creation');
  assert.equal(upEventType('60015'), 'store_action');
  assert.equal(upEventType('12004'), 'item_state_toggle');
  assert.equal(upEventType('12005'), 'option_state_toggle');
  assert.equal(upEventType('12002'), 'hub_menu_publish');
  assert.equal(upEventType('60019'), 'webhook_order_retry');
  assert.equal(upEventType('order_placed'), 'order_placed', 'a name is read too');
  assert.equal(upEventType('99999'), null);
  assert.equal(upEventType(''), null);
  // every event we register has a code
  for (const e of UP_WEBHOOK_EVENTS) assert.ok(Object.values(UP_EVENT_CODES).includes(e), e);
  assert.equal(parseUpWebhook('18', fixture('docs_order_placed.json')).event, 'order_placed');
  assert.equal(parseUpWebhook('60012', fixture('docs_rider_status_update.json')).event, 'rider_status_update');
  assert.deepEqual(parseUpWebhook('99999', { a: 1 }), { event: null, raw: { a: 1 } });
});

test('order_placed: dedupe key, venue and state before the full mapping', () => {
  const o = parseOrderPlaced(fixture('docs_order_placed.json'));
  assert.deepEqual(o, { event: 'order_placed', upOrderId: 3444567, ref: 'UP-3444567', storeRef: 'S1-4901dgh#', upStoreId: 1712, bizId: 324255235, channel: 'zomato', state: 'Placed', modifiedFrom: null, modifiedTo: null });
  const e = parseOrderPlaced(fixture('hand_grubhub_edited_cash.json'));
  assert.equal(e.modifiedFrom, 'UP-7700050');
});

test('rider_status_update: name, phone and current state for the order card', () => {
  const r = parseRiderStatusUpdate(fixture('docs_rider_status_update.json'));
  assert.equal(r.ref, 'UP-1731');
  assert.equal(r.storeRef, '101BEKO');
  assert.equal(r.state, 'Delivered');
  assert.deepEqual(r.rider, { name: 'Sam Rider', phone: '9999999999', altPhone: '8888888888' });
  assert.deepEqual(r.updates.map((u) => u.status), ['assigned', 'at-store', 'out-for-delivery', 'delivered']);
  assert.equal(r.lastAt, 1567068210000);
  assert.equal(r.channelOrderId, '5017430');
  assert.equal(r.mode, 'aggregator');
});

test('inventory_update: the menu push result with every entity that failed, in words the Back Office can show', () => {
  const r = parseInventoryUpdate(fixture('docs_inventory_update.json'));
  assert.equal(r.reference, '121e22cdcca04a07b4ef3a6914a12cbe');
  assert.equal(r.storeRef, 'ACME-311');
  assert.equal(r.master, false);
  assert.equal(r.ok, false);
  assert.deepEqual(r.errors, [{ entity: 'items', refId: 'I-4', name: 'Bacon roll', message: "Item Bacon roll: Required attribute(s) missing: ['price']", detail: "Required attribute(s) missing: ['price']" }]);
  assert.deepEqual(r.stats.items, { updated: 1, errors: 1, created: 1, deleted: 1 });
  // the master push callback has no store
  const m = parseInventoryUpdate({ reference: 'r1', stats: { items: { updated: 2, errors: 0, created: 0, deleted: 0 } }, items: [{ ref_id: 'a', upipr_status: { action: 'U', id: 1, error: false } }] });
  assert.equal(m.master, true);
  assert.equal(m.storeRef, null);
  assert.equal(m.ok, true);
});

test('store_creation: one result per store, errors named', () => {
  const r = parseStoreCreation(fixture('docs_store_creation.json'));
  assert.equal(r.reference, '48e262cdcca04a07b4ef3a6914a23cbe');
  assert.equal(r.ok, false);
  assert.deepEqual(r.stores.map((s) => [s.refId, s.upId, s.action, s.error]), [['loc-0001', 3922, 'A', false], ['loc-0002', 3923, 'U', false], ['loc-0003', null, null, true]]);
  assert.equal(r.stores[2].message, "Required store attribute(s) missing: ['city']");
});

test('store_action: every docs sample; live, disconnect, failed and locked by the platform', () => {
  const f = fixture('docs_store_action.json');
  const en = parseStoreAction(f.enable_api);
  assert.deepEqual([en.action, en.storeRef, en.platform, en.platformName, en.source, en.ok, en.orderingOn, en.editable], ['enable', 'POS-STORE-1', 'ubereats', 'Uber Eats', 'api', true, true, true]);
  assert.equal(en.referenceId, 'a1b2c3d4e5f6g7h8i9j0');
  const locked = parseStoreAction(f.platform_disabled);
  assert.equal(locked.orderingOn, false);
  assert.equal(locked.editable, false, 'only the platform\'s support can turn it back on');
  assert.equal(locked.reasonCode, 'aggregator_disabled');
  const failed = parseStoreAction(f.failed_api);
  assert.equal(failed.ok, false);
  assert.equal(failed.orderingOn, null, 'a failed action changes nothing');
  assert.equal(parseStoreAction(f.live).live, true);
  assert.equal(parseStoreAction(f.live).orderingOn, true);
  assert.equal(parseStoreAction(f.disconnect).disconnected, true);
  assert.equal(parseStoreAction(f.disable_prime).reason, 'Staff unavailable');
  for (const k of Object.keys(f).filter((k) => k !== '_note')) assert.equal(parseUpWebhook('60015', f[k]).event, 'store_action');
});

test('item_state_toggle and option_state_toggle: two different shapes, one result list', () => {
  const it = parseItemStateToggle(fixture('docs_item_state_toggle.json'));
  assert.equal(it.enabled, true);
  assert.equal(it.platform, 'zomato');
  assert.equal(it.storeRef, '53');
  assert.deepEqual(it.results.map((r) => [r.refId, r.ok]), [['843', true], ['18', false]]);
  assert.deepEqual(it.failed.map((r) => r.refId), ['18']);
  assert.equal(it.referenceId, '5555dfef08f8af8b8c230955dfef81');
  const op = parseOptionStateToggle(fixture('docs_option_state_toggle.json'));
  assert.equal(op.enabled, false);
  assert.equal(op.storeRef, '37', 'the store sits at the root on this one');
  assert.deepEqual(op.results, [{ refId: '12', upId: 154347, ok: false, reason: 'Option is not on the published menu. Publish the menu again.', storeRef: '37' }]);
});

test('hub_menu_publish: no payload in the docs, read with care and kept whole', () => {
  const r = parseHubMenuPublish({ platform: 'deliveroo', location_ref_id: 'loc-0001', status: 'success', reference_id: 'p1' });
  assert.deepEqual([r.platform, r.storeRef, r.ok, r.referenceId], ['deliveroo', 'loc-0001', true, 'p1']);
  const f = parseHubMenuPublish({ platform: 'justeat', status: false, message: 'Menu has errors' });
  assert.equal(f.ok, false);
  assert.equal(f.message, 'Menu has errors');
  assert.equal(parseHubMenuPublish({}).ok, null);
  assert.deepEqual(parseHubMenuPublish({ x: 1 }).raw, { x: 1 });
});

test('Webhook Order Retry callback', () => {
  assert.deepEqual(parseWebhookRetry(fixture('docs_webhooks.json').retry_callback), { event: 'webhook_order_retry', referenceId: '45faaa55-f28f-46dd-a817-3468444f55fa', retried: 8, failed: 2 });
});
