/**
 * urbanpiperPayloads.test.js: stock toggles (chunked), the store, store toggle (pause) and webhook
 * registration bodies (supabase/functions/_shared/urbanpiper-map.ts). Run: `node --test "src/lib/urbanpiper/*.test.js"`.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  stockTogglePayloads, stockResyncPayloads, stockDelta, storePayload, upTimings, storeTogglePayload, webhookPayloads,
  webhookRetryPayload, buildUpMenu, STOCK_TOGGLE_CHUNK, STORE_PAUSE_MIN_MS, STORE_PAUSE_MARGIN_MS, UP_WEBHOOK_EVENTS, WEBHOOK_RETRY_UNITS,
} from '../../../supabase/functions/_shared/urbanpiper-map.ts';
import { menuInput } from './menuFixture.js';

const fixture = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const DOCS = fixture('docs_webhooks.json');
const ids = (n, p = 'i') => Array.from({ length: n }, (_, i) => `${p}${i}`);

test('stock toggles: at most 400 refs a request, items and options in separate requests, the docs shape', () => {
  assert.equal(STOCK_TOGGLE_CHUNK, 400);
  const out = stockTogglePayloads({ locationRefId: 'loc-0001', disable: { items: ids(950), options: ids(401, 'o') }, enable: { items: ['a'] } });
  assert.deepEqual(out.map((p) => [p.action, (p.item_ref_ids || p.option_ref_ids).length, p.item_ref_ids ? 'items' : 'options']), [
    ['disable', 400, 'items'], ['disable', 400, 'items'], ['disable', 150, 'items'],
    ['disable', 400, 'options'], ['disable', 1, 'options'],
    ['enable', 1, 'items'],
  ]);
  for (const p of out) {
    assert.ok(!(p.item_ref_ids && p.option_ref_ids), 'never both in one request');
    for (const k of Object.keys(p)) assert.ok(k in DOCS.menu_toggle_request, `${k} is a documented key`);
  }
  // nothing to send, nothing sent; repeats are sent once
  assert.deepEqual(stockTogglePayloads({ locationRefId: 'l' }), []);
  assert.deepEqual(stockTogglePayloads({ locationRefId: 'l', disable: { items: ['a', 'a', 'b'] } }), [{ location_ref_id: 'l', item_ref_ids: ['a', 'b'], action: 'disable' }]);
  // turn back on later: only on disable
  const later = stockTogglePayloads({ locationRefId: 'l', disable: { items: ['a'] }, enable: { items: ['b'] }, turnOnAt: 1681200990000 });
  assert.equal(later[0].turn_on_at, 1681200990000);
  assert.equal(later[1].turn_on_at, undefined);
});

test('full resync: enable all, then disable the sold out set', () => {
  const out = stockResyncPayloads('loc-0001', { items: ['a'], options: ['o1'] });
  assert.deepEqual(out.map((p) => p.action), ['enable_all', 'enable_all', 'disable', 'disable']);
  assert.deepEqual(out[0], { location_ref_id: 'loc-0001', item_ref_ids: [], action: 'enable_all' });
  assert.deepEqual(out[1], { location_ref_id: 'loc-0001', option_ref_ids: [], action: 'enable_all' });
});

test('stock delta: only what changed, and a sold out product takes its options (every group it sits in)', () => {
  const { refs } = buildUpMenu(menuInput(), { scope: 'store', platforms: ['deliveroo'] });
  const d = stockDelta(['item-flat-white'], ['item-oat-milk', 'item-brown-sauce', 'item-latte-lg'], refs);
  assert.deepEqual(d.disable.items, [], 'Oat milk, Brown sauce and a size are not sold on their own');
  assert.deepEqual(d.disable.options.sort(), ['grp-sauce-paid~item-brown-sauce', 'item-brown-sauce', 'item-latte-lg', 'item-oat-milk']);
  assert.deepEqual(d.enable, { items: ['item-flat-white'], options: [] });
  // an option id sold out on its own
  const o = stockDelta([], ['o-shot'], refs);
  assert.deepEqual(o.disable, { items: [], options: ['o-shot'] });
  // the worked example: 86 Oat milk on the POS disables the option on UrbanPiper
  const payloads = stockTogglePayloads({ locationRefId: 'loc-0001', ...stockDelta([], ['item-oat-milk'], refs) });
  assert.deepEqual(payloads, [{ location_ref_id: 'loc-0001', option_ref_ids: ['item-oat-milk'], action: 'disable' }]);
});

test('store: ref_id is the Ops location id, timings HH:MM:SS, minimum pickup time in seconds', () => {
  const docsKeys = new Set(Object.keys(fixture('docs_store_request.json').stores[0]));
  const { store, warnings } = storePayload({
    id: 'ops-loc-uuid-0001', name: 'Bean Corner Central', city: 'Sample Town', address: { line1: '1 Sample Street', postcode: 'AB1 2CD' },
    latitude: 53.8, longitude: -1.55, phone: '0113 000 0000',
    opening_hours: { weekly: { mon: [{ open: '07:30', close: '15:00' }], tue: [{ open: '07:30', close: '15:00' }, { open: '17:00', close: '22:30' }], fri: [{ open: '18:00', close: '02:00' }], sat: [], sun: [] } },
  }, { platforms: ['deliveroo', 'justeat'], platformData: [{ name: 'deliveroo', platform_store_id: 'dr-123' }], minPickupMinutes: 15, minDeliveryMinutes: 30 });
  assert.deepEqual(warnings, []);
  for (const k of Object.keys(store)) assert.ok(docsKeys.has(k), `${k} is a documented store key`);
  assert.equal(store.ref_id, 'ops-loc-uuid-0001');
  assert.equal(store.min_pickup_time, 900);
  assert.equal(store.min_delivery_time, 1800);
  assert.equal(store.address, '1 Sample Street, AB1 2CD');
  assert.deepEqual(store.included_platforms, ['deliveroo', 'justeat']);
  assert.equal(store.excluded_platforms, undefined, 'never both lists');
  assert.deepEqual(store.platform_data, [{ name: 'deliveroo', platform_store_id: 'dr-123' }]);
  assert.deepEqual(store.timings, [
    { day: 'monday', slots: [{ start_time: '07:30:00', end_time: '15:00:00' }] },
    { day: 'tuesday', slots: [{ start_time: '07:30:00', end_time: '15:00:00' }, { start_time: '17:00:00', end_time: '22:30:00' }] },
    { day: 'friday', slots: [{ start_time: '18:00:00', end_time: '23:59:59' }] },
    { day: 'saturday', slots: [{ start_time: '00:00:00', end_time: '02:00:00' }] },
  ], 'past midnight is split into the next morning');
  for (const d of store.timings) for (const s of d.slots) assert.match(s.start_time + s.end_time, /^\d{2}:\d{2}:\d{2}\d{2}:\d{2}:\d{2}$/);
});

test('store warnings: no name or city, no platform, Just Eat or Uber Eats with no hours', () => {
  const { warnings } = storePayload({ id: 'x', name: '' }, { platforms: ['justeat'] });
  assert.deepEqual(warnings.map((w) => w.code), ['store_details', 'store_timings']);
  assert.deepEqual(storePayload({ id: 'x', name: 'A', city: 'B' }, {}).warnings.map((w) => w.code), ['store_platforms']);
  assert.deepEqual(upTimings(null), []);
});

test('store toggle: pause with turn_on_at 5 minutes to 30 days ahead, reason codes from the docs', () => {
  const now = Date.UTC(2026, 11, 17, 12, 0);
  const p = storeTogglePayload({ locationRefId: 'loc-0001', platforms: ['deliveroo', 'ubereats'], action: 'disable', turnOnAt: now + 60 * 60_000, reasonCode: 'high_order_volume', nowMs: now });
  assert.deepEqual(p, { location_ref_id: 'loc-0001', platforms: ['deliveroo', 'ubereats'], action: 'disable', turn_on_at: now + 60 * 60_000, reason_code: 'high_order_volume' });
  const soon = storeTogglePayload({ locationRefId: 'l', platforms: ['deliveroo'], action: 'disable', turnOnAt: now + 2 * 60_000, nowMs: now });
  assert.equal(soon.turn_on_at, now + STORE_PAUSE_MIN_MS + STORE_PAUSE_MARGIN_MS, 'too soon is moved up to just past the 5 minute floor');
  assert.throws(() => storeTogglePayload({ locationRefId: 'l', platforms: ['deliveroo'], action: 'disable', turnOnAt: now + 31 * 24 * 60 * 60_000, nowMs: now }), /30 days/);
  assert.equal(storeTogglePayload({ locationRefId: 'l', platforms: ['deliveroo'], action: 'disable', reasonCode: 'made_up' }).reason_code, 'other');
  assert.deepEqual(storeTogglePayload({ locationRefId: 'l', platforms: ['deliveroo'], action: 'enable', turnOnAt: now, nowMs: now }), { location_ref_id: 'l', platforms: ['deliveroo'], action: 'enable' }, 'turn_on_at only with disable');
  assert.deepEqual(storeTogglePayload({ locationRefId: 'POS-STORE-1', platforms: ['ubereats', 'talabat'], action: 'enable' }), DOCS.store_toggle_request);
  assert.throws(() => storeTogglePayload({ locationRefId: 'l', platforms: [], action: 'publish' }), /at least one/);
  assert.throws(() => storeTogglePayload({ locationRefId: 'l', platforms: ['deliveroo'], action: 'explode' }), /Unknown store action/);
});

test('webhooks: one registration per event we use, one URL, our secret in our own header', () => {
  const list = webhookPayloads({ url: 'https://example.com/functions/v1/urbanpiper-webhook', headerName: 'X-ServOS-Secret', secret: 's3cret' });
  assert.deepEqual(list.map((w) => w.event_type), [...UP_WEBHOOK_EVENTS]);
  for (const w of list) {
    assert.deepEqual(Object.keys(w).sort(), Object.keys(DOCS.create_request).sort(), 'the docs body shape');
    assert.equal(w.active, true);
    assert.equal(w.retrial_interval_units, WEBHOOK_RETRY_UNITS);
    assert.deepEqual(w.headers, { 'x-servos-secret': 's3cret' });
  }
  assert.equal(WEBHOOK_RETRY_UNITS, 'minutes');
  assert.throws(() => webhookPayloads({ url: 'https://e.com', headerName: 'Content-Type', secret: 's' }), /header/);
  assert.throws(() => webhookPayloads({ url: 'https://e.com', headerName: 'x-upr-event-type', secret: 's' }), /header/);
  assert.throws(() => webhookPayloads({ url: 'http://e.com', headerName: 'x-a', secret: 's' }), /https/);
  assert.throws(() => webhookPayloads({ url: 'https://e.com', headerName: 'x-a', secret: '' }), /secret/);
});

test('webhook order retry body: event 18 as a number, epoch ms, 24 hours at most, never in the future', () => {
  const now = Date.UTC(2026, 11, 17, 12, 0);
  const day = 24 * 60 * 60_000;
  assert.deepEqual(webhookRetryPayload(now - 2 * 60 * 60_000, now, now), { event_type: 18, start_time: now - 2 * 60 * 60_000, end_time: now });
  const wide = webhookRetryPayload(now - 3 * day, now + 60_000, now);
  assert.equal(wide.end_time, now);
  assert.equal(wide.end_time - wide.start_time, day);
  assert.equal(typeof wide.event_type, 'number');
  assert.deepEqual(Object.keys(wide), Object.keys(DOCS.retry_request));
});
