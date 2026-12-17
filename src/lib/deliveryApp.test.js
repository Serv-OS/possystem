// node --test: "this is a delivery app order" is one neutral rule (supabase/functions/_shared/deliveryApp.js).
// A HubRise order (source 'hubrise') and a neutral one (source 'delivery_app', customer.provider
// 'urbanpiper') take the SAME path at every place that used to ask `source === 'hubrise'`, and a
// HubRise order behaves exactly as it did. Pure rules are called; the wiring in files node cannot load
// (the store, the screens, the edge function) is read as text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  DELIVERY_APP_SOURCE, DELIVERY_APP_SOURCES, isDeliveryAppSource, isDeliveryAppOrder, providerOf,
  deliveryProvider, channelCheckId, deliveryAppFallbackName, deliveryAppName,
} from '../../supabase/functions/_shared/deliveryApp.js';
import { createDeliveryAppPush, URBANPIPER_FUNCTIONS, urbanpiperConnectedKey } from './deliveryAppRouter.js';
import { autoRoutable, noticeLines } from './channelRouteGate.js';
import { fallbackTypeForChannel, applyQueueLookup, parseLegacyTicket, kdsTypeKey, buildTicketMeta, CHANNEL_SOURCE } from './kds/kdsTicket.js';
import { stickerHeader, stickerHeadline } from './itemSticker.js';
import { earnChannelFor } from './loyaltyEarnItems.js';
import { checkSourceFor } from './voidRules.js';
import { channelVisible } from './channelMenu.js';
import { optionHiddenOn } from './soldAs.js';
import { placeOf } from './salesBreakdown.js';
import { channelCancelAlert } from './ezcaterCatering.js';
import { channelKeyOf, orderNumberOf, evaluateOrder, CHANNELS, ORDER_TYPES, STEPS, DEFAULT_SETTINGS } from './orderScreen/orderScreenStatus.js';
import { sourceFilterKey, uniqueSources, applyFilters, SOURCE_LABEL } from '../backoffice/sections/reports/_filters.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

// The same order through both pipes.
const HR = { ref: 'HR-a1b2c3', source: 'hubrise', type: 'delivery', status: 'received', customer: { name: 'Sam T', channel: 'Deliveroo', collectionCode: 'A7F3', paid: true } };
const UP = { ref: 'UP-90001', source: 'delivery_app', type: 'delivery', status: 'received', customer: { name: 'Sam T', channel: 'Deliveroo', collectionCode: 'A7F3', paid: true, provider: 'urbanpiper' } };

// ── the rule itself ──────────────────────────────────────────────────────────

test('the rule: hubrise and delivery_app are delivery app sources, nothing else is', () => {
  assert.equal(DELIVERY_APP_SOURCE, 'delivery_app');
  assert.deepEqual([...DELIVERY_APP_SOURCES], ['hubrise', 'delivery_app']);
  assert.ok(Object.isFrozen(DELIVERY_APP_SOURCES));
  for (const s of DELIVERY_APP_SOURCES) assert.equal(isDeliveryAppSource(s), true, s);
  for (const s of ['pos', 'kiosk', 'online', 'qr', 'catering', 'ezcater', 'adyen_pay_at_table', 'delivery', '', null, undefined, 'HUBRISE']) {
    assert.equal(isDeliveryAppSource(s), false, String(s));
  }
  assert.equal(isDeliveryAppOrder(HR), true);
  assert.equal(isDeliveryAppOrder(UP), true);
  assert.equal(isDeliveryAppOrder({ source: 'online' }), false);
  assert.equal(isDeliveryAppOrder(null), false);
});

test('the pipe: hubrise for a HubRise order, customer.provider for a neutral one, null for anything else', () => {
  assert.equal(deliveryProvider(HR), 'hubrise');
  assert.equal(deliveryProvider({ ...HR, customer: { provider: 'urbanpiper' } }), 'hubrise', 'a HubRise order is HubRise whatever it carries');
  assert.equal(deliveryProvider(UP), 'urbanpiper');
  assert.equal(providerOf('delivery_app', { provider: ' UrbanPiper ' }), 'urbanpiper');
  assert.equal(providerOf('delivery_app', {}), null);
  assert.equal(providerOf('delivery_app', null), null);
  assert.equal(providerOf('online', { provider: 'urbanpiper' }), null);
  assert.equal(deliveryProvider(null), null);
});

test('the closed check id: byte identical chk-hr- for HubRise, chk-up- for UrbanPiper, null for other orders', () => {
  // the id every HubRise sale has always been booked under (store bookChannelSale and the POS close)
  assert.equal(channelCheckId(HR), `chk-hr-${HR.ref}`);
  assert.equal(channelCheckId({ ref: 'HR-x', source: 'hubrise' }), 'chk-hr-HR-x');
  assert.equal(channelCheckId(UP), 'chk-up-UP-90001');
  assert.equal(channelCheckId({ ref: 'X-1', source: 'delivery_app', customer: {} }), 'chk-da-X-1', 'a pipe ServOS does not know still gets one stable id');
  assert.equal(channelCheckId({ ref: 'OL-1', source: 'online' }), null);
  assert.equal(channelCheckId({ source: 'hubrise' }), null);
});

test('the name when there is no platform name: HubRise as before, Delivery app for the neutral one', () => {
  assert.equal(deliveryAppFallbackName(HR), 'HubRise');
  assert.equal(deliveryAppFallbackName(UP), 'Delivery app');
  assert.equal(deliveryAppName(HR), 'Deliveroo');
  assert.equal(deliveryAppName(UP), 'Deliveroo');
  assert.equal(deliveryAppName({ source: 'hubrise', customer: {} }), 'HubRise');
  assert.equal(deliveryAppName({ source: 'delivery_app', customer: { channel: '' } }), 'Delivery app');
});

// ── the push router ──────────────────────────────────────────────────────────

function fakeRouter({ hubriseOn = false, upOn = false, failUp = false } = {}) {
  const calls = [];
  const store = new Map();
  if (upOn) store.set(urbanpiperConnectedKey('loc-1'), '1');
  const hubrise = {
    pushStatus: (...a) => { calls.push(['hubrise.status', ...a]); return Promise.resolve({ ok: true }); },
    pushStock: (...a) => { calls.push(['hubrise.stock', ...a]); return Promise.resolve({ ok: true }); },
    resyncStock: (...a) => { calls.push(['hubrise.resync', ...a]); return Promise.resolve({ ok: true }); },
    pushCatalog: (...a) => { calls.push(['hubrise.menu', ...a]); return Promise.resolve({ ok: true }); },
    isConnected: (loc) => hubriseOn && loc === 'loc-1',
    isAutoReceipt: () => true,
  };
  const invoke = (fn, body) => {
    calls.push(['invoke', fn, body]);
    return failUp ? Promise.reject(new Error('Function not found')) : Promise.resolve({ ok: true });
  };
  const storage = { get: (k) => (store.has(k) ? store.get(k) : null), set: (k, v) => store.set(k, v) };
  return { calls, store, r: createDeliveryAppPush({ invoke, hubrise, storage, getLocation: () => 'loc-device' }) };
}

test('router: a HubRise order status goes to the HubRise wrapper with exactly the arguments it always had', async () => {
  const { calls, r } = fakeRouter();
  await r.pushOrderStatus(HR, 'accept', { locationId: 'loc-1' });
  await r.pushOrderStatus(HR, 'accept', { locationId: 'loc-1', delay_minutes: 10 });
  await r.pushOrderStatus(HR, 'cancel', { locationId: 'loc-1', reason: 'Voided: x' });
  await r.pushOrderStatus(HR, 'ready');   // no venue given: this device's
  assert.deepEqual(calls, [
    ['hubrise.status', 'loc-1', HR.ref, 'accept', {}],
    ['hubrise.status', 'loc-1', HR.ref, 'accept', { delay_minutes: 10 }],
    ['hubrise.status', 'loc-1', HR.ref, 'cancel', { reason: 'Voided: x' }],
    ['hubrise.status', 'loc-device', HR.ref, 'ready', {}],
  ]);
});

test('router: an UrbanPiper order status goes to urbanpiper-order-status; an unknown pipe pushes nothing', async () => {
  const { calls, r } = fakeRouter();
  await r.pushOrderStatus(UP, 'accept', { locationId: 'loc-1', delay_minutes: 5 });
  await r.pushOrderStatus(UP, 'reject', { locationId: 'loc-1', reason: 'Rejected by store' });
  assert.deepEqual(calls, [
    ['invoke', URBANPIPER_FUNCTIONS.status, { ops_location_id: 'loc-1', ref: UP.ref, action: 'accept', delay_minutes: 5 }],
    ['invoke', 'urbanpiper-order-status', { ops_location_id: 'loc-1', ref: UP.ref, action: 'reject', reason: 'Rejected by store' }],
  ]);
  assert.equal(await r.pushOrderStatus({ ref: 'X', source: 'delivery_app', customer: {} }, 'accept'), null);
  assert.equal(await r.pushOrderStatus({ ref: 'OL-1', source: 'online' }, 'accept'), null);
  assert.equal(calls.length, 2);
});

test('router: stock, resync and menu go to every connected pipe; one failing never stops the other', async () => {
  const both = fakeRouter({ hubriseOn: true, upOn: true, failUp: true });
  assert.deepEqual(both.r.connectedProviders('loc-1'), ['hubrise', 'urbanpiper']);
  assert.equal(both.r.isDeliveryAppConnected('loc-1'), true);
  const res = await both.r.pushStock('loc-1', [{ itemId: 'i1', is86: true }]);
  assert.deepEqual(res.map((x) => [x.provider, x.ok]), [['hubrise', true], ['urbanpiper', false]]);
  assert.equal(res[1].error, 'Function not found', 'a function not deployed yet settles quietly');
  await both.r.resyncStock('loc-1');
  await both.r.pushMenu('loc-1');
  assert.deepEqual(both.calls, [
    ['hubrise.stock', 'loc-1', [{ itemId: 'i1', is86: true }]],
    // Stage 4: the POS shape [{ itemId, is86 }] goes up in the SERVER API shape [{ id, available }].
    ['invoke', 'urbanpiper-stock-push', { ops_location_id: 'loc-1', changes: [{ id: 'i1', available: false }] }],
    ['hubrise.resync', 'loc-1'],
    ['invoke', 'urbanpiper-stock-push', { ops_location_id: 'loc-1', full: true }],
    ['hubrise.menu', 'loc-1'],
    ['invoke', 'urbanpiper-menu-push', { ops_location_id: 'loc-1' }],
  ]);
  // HubRise only: exactly the one HubRise push as before.
  const hr = fakeRouter({ hubriseOn: true });
  await hr.r.pushStock('loc-1', [{ itemId: 'i1', is86: false }]);
  assert.deepEqual(hr.calls, [['hubrise.stock', 'loc-1', [{ itemId: 'i1', is86: false }]]]);
  // Nothing connected (or no venue): nothing is sent.
  const none = fakeRouter();
  assert.equal(none.r.isDeliveryAppConnected('loc-1'), false);
  assert.deepEqual(await none.r.pushStock('loc-1', []), []);
  assert.deepEqual(await both.r.pushStock(null, []), []);
  assert.equal(none.calls.length, 0);
});

test('router: the UrbanPiper flags live beside the HubRise ones; the receipt setting follows the order pipe', () => {
  const { r, store } = fakeRouter();
  r.setUrbanpiperConnected('loc-1', true);
  assert.equal(store.get('rpos-urbanpiper-connected-loc-1'), '1');
  assert.equal(r.isUrbanpiperConnected('loc-1'), true);
  r.setUrbanpiperConnected('loc-1', false);
  assert.equal(r.isUrbanpiperConnected('loc-1'), false);
  assert.equal(r.isUrbanpiperAutoReceipt('loc-1'), true, 'default on, like HubRise');
  r.setUrbanpiperAutoReceipt('loc-1', false);
  assert.equal(r.isDeliveryAutoReceipt(UP, 'loc-1'), false);
  assert.equal(r.isDeliveryAutoReceipt(HR, 'loc-1'), true, 'a HubRise order reads the HubRise setting');
  assert.equal(r.isDeliveryAutoReceipt({ source: 'online' }, 'loc-1'), false);
});

// ── each swapped site, HubRise and delivery_app side by side ─────────────────

test('channel route gate: both wait for Accept, both route once accepted; notices skip the same lines', () => {
  for (const o of [HR, UP]) {
    assert.equal(autoRoutable({ source: o.source, status: 'received' }), false, o.source);
    assert.equal(autoRoutable({ source: o.source, status: 'prep' }), true, o.source);
  }
  assert.equal(autoRoutable({ source: 'online', status: 'received' }), true);
  const unrouted = [{ itemId: 'known' }, { itemId: 'gone' }];
  const menuItems = [{ id: 'known' }];
  assert.deepEqual(noticeLines({ unrouted, source: 'delivery_app', menuItems }), noticeLines({ unrouted, source: 'hubrise', menuItems }));
  assert.deepEqual(noticeLines({ unrouted, source: 'delivery_app', menuItems }), [{ itemId: 'known' }]);
  assert.deepEqual(noticeLines({ unrouted, source: 'kiosk', menuItems }), unrouted);
});

test('kitchen tickets: a delivery_app ticket is a delivery ticket with the app name and code, like HubRise', () => {
  assert.equal(fallbackTypeForChannel('delivery_app'), fallbackTypeForChannel('hubrise'));
  assert.equal(fallbackTypeForChannel('delivery_app'), 'delivery');
  assert.equal(CHANNEL_SOURCE.hubrise, 'HubRise');
  const legacyUp = parseLegacyTicket({ table: 'Delivery app UP-90001', server: 'Sam T' });
  assert.equal(legacyUp.channel, 'delivery_app');
  assert.equal(legacyUp.orderRef, 'UP-90001');
  const legacyHr = parseLegacyTicket({ table: 'HubRise HR-a1b2c3', server: 'Sam T' });
  assert.equal(legacyHr.channel, 'hubrise');
  const q = (o) => ({ type: 'delivery', customer: o.customer });
  const a = applyQueueLookup(legacyHr, q(HR));
  const b = applyQueueLookup(legacyUp, q(UP));
  for (const k of ['orderType', 'orderNo', 'source', 'customerName']) assert.equal(b[k], a[k], k);
  assert.equal(b.orderNo, 'A7F3');
  assert.equal(b.source, 'Deliveroo');
  assert.equal(kdsTypeKey(buildTicketMeta({ channel: 'delivery_app' })), kdsTypeKey(buildTicketMeta({ channel: 'hubrise' })));
});

test('item stickers: the app name heads both; a delivery app label is self describing on both', () => {
  const delivery = { channel: 'Deliveroo' };
  assert.equal(stickerHeader({ channel: 'delivery_app', orderType: 'delivery' }, delivery), stickerHeader({ channel: 'hubrise', orderType: 'delivery' }, delivery));
  assert.equal(stickerHeader({ channel: 'delivery_app', orderType: 'delivery' }, delivery), 'Deliveroo · Delivery');
  assert.equal(stickerHeader({ channel: 'delivery_app' }), 'Delivery app');
  assert.equal(stickerHeadline({}, 'Delivery app UP-90001'), 'Delivery app UP-90001');
  assert.equal(stickerHeadline({}, 'HubRise HR-a1b2c3'), 'HubRise HR-a1b2c3');
});

test('loyalty, void tombstones, menus, options and sales places: the same answer for both sources', () => {
  assert.equal(earnChannelFor({ source: 'delivery_app', orderType: 'delivery' }), 'delivery_app');
  assert.equal(earnChannelFor({ source: 'hubrise', orderType: 'delivery' }), 'hubrise');
  assert.equal(checkSourceFor('delivery_app'), 'delivery_app', 'a tombstone keeps its source (the constraint allows it after 20270205a)');
  assert.equal(checkSourceFor('hubrise'), 'hubrise');
  const noDelivery = { visibility: { online: true, onlineDelivery: false } };
  const shown = { visibility: { online: true, onlineDelivery: true } };
  for (const ch of ['hubrise', 'delivery_app']) {
    assert.equal(channelVisible(noDelivery, ch), false, ch);
    assert.equal(channelVisible(shown, ch), true, ch);
  }
  const linked = { visibility: { notShownOn: ['onlineDelivery'] } };
  assert.equal(optionHiddenOn(linked, 'delivery_app'), optionHiddenOn(linked, 'hubrise'));
  assert.equal(optionHiddenOn(linked, 'delivery_app'), true);
  assert.equal(optionHiddenOn({ visibility: { notShownOn: ['online'] } }, 'delivery_app'), true);
  assert.equal(placeOf({ source: 'delivery_app' }), placeOf({ source: 'hubrise' }));
  assert.equal(placeOf({ source: 'delivery_app' }), 'partner');
});

test('cancel alert: a platform cancel raises the same red card for both', () => {
  const ev = (o) => channelCancelAlert({ eventType: 'UPDATE', new: { ...o, status: 'cancelled' }, old: { ...o, status: 'prep' } });
  const a = ev(HR);
  const b = ev(UP);
  assert.deepEqual({ ...b, source: 'x', ref: 'x' }, { ...a, source: 'x', ref: 'x' });
  assert.equal(a.source, 'hubrise', 'HubRise exactly as before');
  assert.equal(b.source, 'delivery_app');
  assert.equal(b.who, 'Deliveroo');
  assert.equal(ev({ ...UP, customer: { provider: 'urbanpiper' } }).who, 'Delivery app');
  assert.equal(ev({ ...HR, customer: {} }).who, 'HubRise');
});

test('order screens (JS mirror of _osd_channel_key, _osd_number and the feed): the same column, number and hiding', () => {
  for (const ch of ['Deliveroo', 'Uber Eats', 'Just Eat', 'DoorDash', 'Grubhub', '']) {
    assert.equal(channelKeyOf('delivery_app', ch), channelKeyOf('hubrise', ch), ch);
  }
  // 17 Dec 2026 (round 2): DoorDash and Grubhub have their own columns.
  assert.equal(channelKeyOf('delivery_app', 'DoorDash'), 'doordash');
  assert.equal(channelKeyOf('delivery_app', 'Grubhub'), 'grubhub');
  assert.equal(channelKeyOf('delivery_app', 'Foodhub'), 'other_app');
  assert.equal(orderNumberOf({ ref: UP.ref, source: 'delivery_app', customer: UP.customer }), 'A7F3');
  assert.equal(orderNumberOf({ ref: 'UP-90001', source: 'delivery_app', customer: {} }), orderNumberOf({ ref: 'HR-90001', source: 'hubrise', customer: {} }));
  const display = {
    name: 'All', sections: [{ id: 'all', title: 'All', channels: CHANNELS.map((c) => c.key), orderTypes: ORDER_TYPES.map((t) => t.key), statuses: [...STEPS], nameFormat: 'short' }],
    settings: { ...DEFAULT_SETTINGS },
  };
  const NOW = Date.parse('2026-12-17T12:00:00Z');
  const t = { createdAt: NOW - 60000, statusChangedAt: NOW - 60000, firstSeenAt: NOW - 60000 };
  for (const status of ['received', 'prep', 'ready']) {
    const a = evaluateOrder({ ...HR, ...t, status }, display, NOW);
    const b = evaluateOrder({ ...UP, ...t, status }, display, NOW);
    assert.equal(b.reason, a.reason, status);
    assert.equal(b.visible, a.visible, status);
    assert.deepEqual({ ...b.row, key: null }, { ...a.row, key: null }, status);
  }
  assert.equal(evaluateOrder({ ...UP, ...t, status: 'received' }, display, NOW).reason, 'unaccepted');
});

test('Back Office source filter: one Delivery apps pill for both, kept under the old hubrise key', () => {
  assert.equal(sourceFilterKey('delivery_app'), 'hubrise');
  assert.equal(sourceFilterKey('hubrise'), 'hubrise');
  assert.equal(sourceFilterKey(null), 'pos');
  assert.equal(sourceFilterKey('kiosk'), 'kiosk');
  assert.equal(SOURCE_LABEL.hubrise, 'Delivery apps');
  const checks = [{ source: 'hubrise' }, { source: 'delivery_app' }, { source: 'kiosk' }, {}];
  assert.deepEqual(uniqueSources(checks), ['hubrise', 'kiosk', 'pos']);
  assert.equal(applyFilters(checks, { source: 'hubrise' }).length, 2);
  assert.equal(applyFilters(checks, { source: 'pos' }).length, 1);
});

// ── wiring the node runner cannot load: read as text ─────────────────────────

test('wiring: every swapped site asks the one rule, and no delivery app branch still names hubrise', () => {
  const store = read('src/store/index.js');
  for (const s of [
    "if (locId && isDeliveryAppConnected(locId)) deliveryAppPushStock(locId, [{ itemId: id, is86: !is86 }]).catch(() => {});",
    'id: channelCheckId(o) || `chk-hr-${o.ref}`,',
    "source: isDeliveryAppSource(o.source) ? o.source : 'hubrise',",
    "pushOrderStatus(o, collectedAction(o), { locationId: record.locationId }).catch(() => {});",
    'pushOrderStatus(o, action, { locationId: getActiveLocationSync(), reason: `Voided: ${reason}` }).catch(() => {});',
    "hubrise: 'HubRise', delivery_app: 'Delivery app'",
    "|| isDeliveryAppSource(order.source);",
    'appCode: isDeliveryAppSource(order.source) ? order.customer?.collectionCode',
    'source: isDeliveryAppSource(order.source) ? (order.customer?.channel || srcLabel)',
    'if (isDeliveryAutoReceipt(o, locId) && !receiptAtKitchenTime(o)) get().printHubriseReceipt?.(o, { manual: true });',
    "pushOrderStatus(o, 'accept', { locationId: locId, ...(delayMinutes ? { delay_minutes: delayMinutes } : {}) }).catch(() => {});",
    'if (!o || !isDeliveryAppSource(o.source) || !supabase || isTrainingMode()) return;',
    'id: channelCheckId(o), ref: o.ref, location_id: locId,',
    'source: o.source,\n      }, { tag: \'bookChannelSale\' });',
    "const push = pushOrderStatus(o, 'reject', { locationId: locId, reason: 'Rejected by store', ...(reasonCode ? { reason_code: reasonCode } : {}) });",
  ]) assert.ok(store.includes(s), s);
  assert.doesNotMatch(store, /\.source === 'hubrise'(?! \? 'Re-push)/, 'the store asks isDeliveryAppSource');
  assert.doesNotMatch(store, /source !== 'hubrise'/);
  assert.doesNotMatch(store, /from '\.\.\/lib\/hubrise'/, 'the store pushes through lib/deliveryAppPush');

  const hub = read('src/surfaces/OrdersHub.jsx');
  for (const s of [
    "if (isDeliveryAppSource(o.source) && !training) {",
    "if (action) pushOrderStatus(o, action, { locationId: getActiveLocationSync() }).catch(() => {});",
    "if (isDeliveryAppSource(o.source) && !training) bookHubriseSale(o);",
    "if (isDeliveryAppSource(o.source)) {\n        const f = buildChannelCloseFields(o, { menuItems: [], taxRates: [] });",
    "const isHubriseNew = isDeliveryAppSource(order.source) && order.status === 'received' && needsDeliveryDecision(order);",
  ]) assert.ok(hub.includes(s), s);
  assert.doesNotMatch(hub, /source === 'hubrise'(?! \? 'HUBRISE')/, 'only the badge fallback word still names HubRise');

  const kds = read('src/surfaces/kds/KDSSurface.jsx');
  assert.ok(kds.includes("if (isDeliveryAppSource(oq.data?.source)) pushOrderStatus({ ...oq.data, ref: key.ref }, step.to, { locationId }).catch(() => {});"));

  const rt = read('src/lib/realtime.js');
  assert.ok(rt.includes("(['kiosk','online','qr'].includes(payload.new?.source) || isDeliveryAppSource(payload.new?.source))"));
  assert.ok(rt.includes("ref: row.ref, source: row.source, customer: row.customer || null"));

  const app = read('src/App.jsx');
  assert.ok(app.includes("const needsDecision = !isCancel && isDeliveryAppSource(alert.source)"));
  assert.ok(app.includes("delivery_app: { icon: 'scooter', label: 'Delivery', bg: '#e8a020' }"));

  const bo = read('src/backoffice/BackOfficeApp.jsx');
  assert.ok(bo.includes("const _src = isDeliveryAppSource(_raw) ? 'hubrise' : ['kiosk', 'online', 'qr', 'catering'].includes(_raw) ? _raw : 'pos';"));
  assert.ok(bo.includes("const _bucket = _src === 'hubrise' ? `hr:${c.customer?.channel || 'Delivery apps'}` : _src;"), 'the hr: key is kept for history');
  assert.ok(read('src/backoffice/sections/reports/OrderSources.jsx').includes('export const srcKey = (c) => isDeliveryAppSource(c.source)'));
  const tx = read('src/backoffice/sections/Transactions.jsx');
  assert.ok(tx.includes("isDeliveryAppSource(c.source) ? (c.customer?.channel || 'Delivery channel')"));
  assert.ok(tx.includes('list.filter(c => sourceFilterKey(c.source) === sourceFilter)'));

  assert.ok(read('supabase/functions/_shared/ownerSnapshot.js').includes("if (isDeliveryAppSource(s) || s === 'ezcater') return 'delivery';"));
  const notify = read('supabase/functions/order-notify/index.ts');
  assert.ok(notify.includes("if (isDeliveryAppSource(source)) return json({ ok: true, skipped: '3rd-party channel' });"));
  assert.ok(notify.includes("import { isDeliveryAppSource } from '../_shared/deliveryApp.js';"));

  assert.ok(read('src/lib/printDoc.js').includes('/^(online|kiosk|qr|table|hubrise|delivery app)\\s/i.test(table)'));
});

test('the push router file wires the HubRise wrappers unchanged and the UrbanPiper functions by name', () => {
  const src = read('src/lib/deliveryAppPush.js');
  for (const s of ['pushStatus: hubrisePushStatus', 'pushStock: hubrisePushStock', 'resyncStock: hubriseResyncStock',
    'pushCatalog: hubrisePushCatalog', 'isConnected: isHubriseConnected', 'isAutoReceipt: isHubriseAutoReceipt']) assert.ok(src.includes(s), s);
  assert.deepEqual({ ...URBANPIPER_FUNCTIONS }, { status: 'urbanpiper-order-status', stock: 'urbanpiper-stock-push', menu: 'urbanpiper-menu-push', connect: 'urbanpiper-connect' });
  // The rule has no imports and no Deno or browser API, so src and the edge functions share it.
  const rule = read('supabase/functions/_shared/deliveryApp.js');
  assert.doesNotMatch(rule, /^import /m);
  assert.doesNotMatch(rule.replace(/\/\/[^\n]*/g, ''), /\bDeno\b|\bwindow\b|localStorage/);
});

test('SQL 20270205a: the constraint gains delivery_app, four functions treat it like hubrise, the rollback undoes it', () => {
  const up = read('supabase/migrations/20270205a_OPS_delivery_app_source.sql');
  const rb = read('supabase/migrations/20270205a_OPS_delivery_app_source_ROLLBACK.sql');
  for (const f of [up, rb]) {
    assert.doesNotMatch(f, /[^\x00-\x7F]/, 'ASCII only');
    assert.match(f, /raise exception 'This file must be run against the OPS DB\.'/);
    assert.match(f, /is not the body this file was written against/);
  }
  assert.ok(up.includes("v_list := v_list || 'delivery_app'::text;"));
  assert.ok(up.includes("when p_source in ('hubrise', 'delivery_app') then"));
  assert.ok(up.includes("if p_source in ('hubrise', 'delivery_app') then"));
  assert.ok(up.includes("case when j.source in ('hubrise','delivery_app','ezcater') and not v_unaccepted then null else 'received' end"));
  assert.ok(up.includes("case when c.source in ('hubrise', 'delivery_app') then coalesce(nullif(c.customer ->> 'channel', ''), 'Delivery channel')"));
  assert.ok(up.includes("on x.source = 'hubrise' and h.ref = x.ref and h.location_id = v_loc"), 'the HubRise link join is unchanged');
  assert.match(up, /as delivery_app_source_ready;\n$/);
  assert.match(rb, /as delivery_app_source_rolled_back;\n$/);
  assert.ok(rb.includes("raise exception 'There are still delivery_app orders or sales, nothing changed.';"));
  for (const s of ["in ('hubrise', 'delivery_app')", "'hubrise','delivery_app','ezcater'"]) {
    assert.ok(!rb.includes(s), `the rollback bodies are the live text with no delivery_app branch: ${s}`);
  }
  assert.ok(rb.includes("when p_source = 'hubrise' then") && rb.includes("case when c.source = 'hubrise' then"));
  // the JS mirror lists the same delivery app sources as the SQL
  for (const s of DELIVERY_APP_SOURCES) assert.ok(up.includes(`'${s}'`), s);
});
