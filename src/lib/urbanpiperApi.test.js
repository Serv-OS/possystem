// node --test: lib/urbanpiper.js, the Back Office and POS wrappers around the urbanpiper-* edge
// functions. The calls are built in lib/urbanpiperApi.js (driven here with a fake invoke) and must
// match the SERVER API in the build notes word for word: function name, action, every body field,
// ops_location_id on every call. lib/urbanpiper.js itself imports the Supabase client (node cannot
// load it), so its wiring is read as text. The demo backend (lib/urbanpiperMock.js) is run too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { createUrbanpiperApi, UP_FUNCTIONS, POLICY_KEYS, STORE_KEYS, unwrapStatus } from './urbanpiperApi.js';
import { createUrbanpiperMock } from './urbanpiperMock.js';
import { URBANPIPER_FUNCTIONS } from './deliveryAppRouter.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

function fake(answer = { ok: true }) {
  const calls = [];
  const api = createUrbanpiperApi((fn, body) => { calls.push([fn, body]); return Promise.resolve(typeof answer === 'function' ? answer(fn, body) : answer); });
  return { api, calls };
}

test('function names are the SERVER API ones, and the same as the POS router uses', () => {
  assert.deepEqual({ ...UP_FUNCTIONS }, {
    connect: 'urbanpiper-connect', menu: 'urbanpiper-menu-push', stock: 'urbanpiper-stock-push',
    toggle: 'urbanpiper-store-toggle', status: 'urbanpiper-order-status',
  });
  assert.equal(UP_FUNCTIONS.status, URBANPIPER_FUNCTIONS.status);
  assert.equal(UP_FUNCTIONS.stock, URBANPIPER_FUNCTIONS.stock);
  assert.equal(UP_FUNCTIONS.menu, URBANPIPER_FUNCTIONS.menu);
});

test('urbanpiper-connect: status, connect, save_store, set_policy, register_webhooks, disconnect', async () => {
  const { api, calls } = fake();
  await api.status('loc-1');
  await api.connect('loc-1', { biz_id: ' 12345 ', api_username: '', api_key: '   ' });
  await api.connect('loc-1', { biz_id: '12345', api_username: 'user1', api_key: 'k-1' });
  await api.saveStore('loc-1', { name: 'Site', city: 'Town', platforms: ['Deliveroo', 'deliveroo', 'ubereats'], timings: [], min_pickup_minutes: 15, junk: 1 });
  await api.setPolicy('loc-1', { default_prep_minutes: 25, auto_print_receipt: false, platform_accepts: { deliveroo: true }, menu_ids: ['m1'], alcohol_category_ids: [], auto_accept: true });
  await api.registerWebhooks('loc-1');
  await api.disconnect('loc-1');
  assert.deepEqual(calls, [
    ['urbanpiper-connect', { action: 'status', ops_location_id: 'loc-1' }],
    ['urbanpiper-connect', { action: 'connect', ops_location_id: 'loc-1', biz_id: '12345' }],
    ['urbanpiper-connect', { action: 'connect', ops_location_id: 'loc-1', biz_id: '12345', api_username: 'user1', api_key: 'k-1' }],
    ['urbanpiper-connect', { action: 'save_store', ops_location_id: 'loc-1', name: 'Site', city: 'Town', platforms: ['deliveroo', 'ubereats'], timings: [], min_pickup_minutes: 15 }],
    ['urbanpiper-connect', { action: 'set_policy', ops_location_id: 'loc-1', platform_accepts: { deliveroo: true }, default_prep_minutes: 25, auto_print_receipt: false, menu_ids: ['m1'], alcohol_category_ids: [] }],
    ['urbanpiper-connect', { action: 'register_webhooks', ops_location_id: 'loc-1' }],
    ['urbanpiper-connect', { action: 'disconnect', ops_location_id: 'loc-1' }],
  ]);
  assert.deepEqual([...POLICY_KEYS], ['platform_accepts', 'default_prep_minutes', 'auto_print_receipt', 'menu_ids', 'alcohol_category_ids']);
  assert.deepEqual([...STORE_KEYS], ['name', 'address', 'city', 'zip', 'phone', 'email', 'timings', 'min_pickup_minutes', 'min_delivery_minutes', 'platforms']);
});

test('status answers bare or wrapped in { status } read the same', async () => {
  const bare = { connected: true, biz_id: '1' };
  assert.deepEqual(await fake(bare).api.status('l'), bare);
  assert.deepEqual(await fake({ status: bare }).api.status('l'), bare);
  assert.deepEqual(unwrapStatus(null), { connected: false });
  assert.deepEqual(unwrapStatus({ connected: false, status: 'x' }), { connected: false, status: 'x' }, 'a string status field is not a wrapper');
});

test('menu, stock, store toggle and order status bodies', async () => {
  const { api, calls } = fake();
  await api.previewMenu('loc-1');
  await api.sendMenu('loc-1');
  await api.resyncStock('loc-1');
  await api.pushStock('loc-1', [{ id: 'i1', available: false }, { id: 'i2', available: 1 }, { available: true }]);
  await api.pause('loc-1', { minutes: 30 });
  await api.pause('loc-1', { minutes: null, platforms: ['Deliveroo'] });
  await api.pause('loc-1');
  await api.resume('loc-1');
  await api.resume('loc-1', { platforms: ['justeat'] });
  await api.pushStatus('loc-1', 'UP-1', 'accept', { prep_minutes: 25 });
  assert.deepEqual(calls, [
    ['urbanpiper-menu-push', { ops_location_id: 'loc-1', preview: true }],
    ['urbanpiper-menu-push', { ops_location_id: 'loc-1' }],
    ['urbanpiper-stock-push', { ops_location_id: 'loc-1', full: true }],
    ['urbanpiper-stock-push', { ops_location_id: 'loc-1', changes: [{ id: 'i1', available: false }, { id: 'i2', available: true }] }],
    ['urbanpiper-store-toggle', { ops_location_id: 'loc-1', action: 'pause', minutes: 30 }],
    ['urbanpiper-store-toggle', { ops_location_id: 'loc-1', action: 'pause', platforms: ['deliveroo'] }],
    ['urbanpiper-store-toggle', { ops_location_id: 'loc-1', action: 'pause' }],
    ['urbanpiper-store-toggle', { ops_location_id: 'loc-1', action: 'resume' }],
    ['urbanpiper-store-toggle', { ops_location_id: 'loc-1', action: 'resume', platforms: ['justeat'] }],
    ['urbanpiper-order-status', { ops_location_id: 'loc-1', ref: 'UP-1', action: 'accept', prep_minutes: 25 }],
  ]);
});

test('an error from the function rejects (the card shows it)', async () => {
  const api = createUrbanpiperApi(() => Promise.reject(new Error('No access to this location')));
  await assert.rejects(api.status('l'), /No access/);
  await assert.rejects(api.sendMenu('l'), /No access/);
});

test('lib/urbanpiper.js: the call() pattern of lib/hubrise.js, the demo backend only in mock mode, every wrapper', () => {
  const src = read('src/lib/urbanpiper.js');
  assert.ok(src.includes("const { data, error } = await supabase.functions.invoke(fn, { body });"));
  assert.ok(src.includes('if (data?.error) throw new Error(data.error);'));
  assert.ok(src.includes('const mock = isMock ? createUrbanpiperMock() : null;'));
  assert.ok(src.includes('const api = createUrbanpiperApi(mock ? mock.invoke : call);'));
  for (const name of ['urbanpiperStatus', 'urbanpiperConnect', 'urbanpiperSaveStore', 'urbanpiperSetPolicy', 'urbanpiperRegisterWebhooks',
    'urbanpiperDisconnect', 'urbanpiperPreviewMenu', 'urbanpiperSendMenu', 'urbanpiperResyncStock', 'urbanpiperPushStock',
    'urbanpiperPause', 'urbanpiperResume', 'urbanpiperPushStatus', 'urbanpiperMenus', 'urbanpiperRefsData']) {
    assert.match(src, new RegExp(`export (const|async function) ${name}\\b`), name);
  }
  assert.doesNotMatch(src, /api_key\s*[:=]\s*['"`]/, 'no key in the browser code');
});

// ── the demo backend ─────────────────────────────────────────────────────────

test('demo backend: connect, store, policy, menu with errors then clean, stock, pause, disconnect', async () => {
  let t = Date.parse('2026-12-17T12:00:00Z');
  const m = createUrbanpiperMock({ now: () => t, wait: 0 });
  const api = createUrbanpiperApi(m.invoke);
  let s = await api.status('l');
  assert.equal(s.connected, false);
  assert.equal(s.configured, true);
  await assert.rejects(api.connect('l', { biz_id: '' }), /business id/);
  await api.connect('l', { biz_id: '777' });
  s = await api.status('l');
  assert.equal(s.connected, true);
  assert.equal(s.biz_id, '777');
  assert.deepEqual(s.platforms.map((p) => p.state), ['live', 'not_ordering', 'waiting']);
  assert.equal(s.webhooks.ok, true);

  await api.saveStore('l', { name: 'Site', city: 'Town', platforms: ['deliveroo', 'doordash'], timings: [] });
  s = await api.status('l');
  assert.deepEqual(s.platforms.map((p) => p.code), ['deliveroo', 'doordash']);
  await api.setPolicy('l', { default_prep_minutes: 25 });
  assert.equal((await api.status('l')).policy.default_prep_minutes, 25);

  const pv = await api.previewMenu('l');
  assert.ok(pv.warnings.length >= 1 && pv.warnings.every((w) => w.name && w.message.includes(w.name)));
  await api.sendMenu('l');
  assert.equal((await api.status('l')).menu.state, 'waiting');
  t += 3000;
  s = await api.status('l');
  assert.equal(s.menu.state, 'failed');
  assert.ok(s.menu.errors.length >= 1 && s.menu.errors.every((e) => e.name && e.message));
  await api.sendMenu('l');
  t += 3000;
  s = await api.status('l');
  assert.equal(s.menu.state, 'done');
  assert.deepEqual(s.menu.errors, []);

  await api.resyncStock('l');
  assert.ok((await api.status('l')).stock.last_push_at);

  await api.pause('l', { minutes: 15, platforms: ['deliveroo'] });
  s = await api.status('l');
  assert.deepEqual(s.paused.platforms, ['deliveroo']);
  t += 16 * 60_000;
  assert.equal((await api.status('l')).paused, null, 'a timed pause runs out');
  await api.pause('l', {});
  assert.equal((await api.status('l')).paused.until, null);
  await api.resume('l');
  assert.equal((await api.status('l')).paused, null);

  await api.disconnect('l');
  assert.equal((await api.status('l')).connected, false);
});
