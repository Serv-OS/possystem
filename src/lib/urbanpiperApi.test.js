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
  await api.deviceStatus('loc-1');
  await api.setPolicy('loc-1', { auto_menu: false });
  await api.disconnect('loc-1');
  assert.deepEqual(calls, [
    ['urbanpiper-connect', { action: 'status', ops_location_id: 'loc-1' }],
    ['urbanpiper-connect', { action: 'connect', ops_location_id: 'loc-1', biz_id: '12345' }],
    ['urbanpiper-connect', { action: 'connect', ops_location_id: 'loc-1', biz_id: '12345', api_username: 'user1', api_key: 'k-1' }],
    ['urbanpiper-connect', { action: 'save_store', ops_location_id: 'loc-1', name: 'Site', city: 'Town', platforms: ['deliveroo', 'ubereats'], timings: [], min_pickup_minutes: 15 }],
    ['urbanpiper-connect', { action: 'set_policy', ops_location_id: 'loc-1', platform_accepts: { deliveroo: true }, default_prep_minutes: 25, auto_print_receipt: false, menu_ids: ['m1'], alcohol_category_ids: [], auto_accept: true }],
    ['urbanpiper-connect', { action: 'register_webhooks', ops_location_id: 'loc-1' }],
    ['urbanpiper-connect', { action: 'device_status', ops_location_id: 'loc-1' }],
    ['urbanpiper-connect', { action: 'set_policy', ops_location_id: 'loc-1', auto_menu: false }],
    ['urbanpiper-connect', { action: 'disconnect', ops_location_id: 'loc-1' }],
  ]);
  assert.deepEqual([...POLICY_KEYS], ['platform_accepts', 'default_prep_minutes', 'auto_print_receipt', 'menu_ids', 'alcohol_category_ids', 'auto_menu', 'auto_accept']);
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
  await api.sendMenu('loc-1', { flush: true });
  await api.menuRefs('loc-1');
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
    ['urbanpiper-menu-push', { ops_location_id: 'loc-1', flush: true }],
    ['urbanpiper-connect', { action: 'menu_refs', ops_location_id: 'loc-1' }],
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
    'urbanpiperPause', 'urbanpiperResume', 'urbanpiperPushStatus', 'urbanpiperMenus', 'urbanpiperRefsData',
    'urbanpiperDeviceStatus', 'urbanpiperCategories']) {
    assert.match(src, new RegExp(`export (const|async function) ${name}\\b`), name);
  }
  assert.doesNotMatch(src, /api_key\s*[:=]\s*['"`]/, 'no key in the browser code');
});

// ── the demo backend (kept in step with the functions of c7934da0) ────────

test('demo backend: the same answers as the functions, step by step', async () => {
  let t = Date.parse('2026-12-17T12:00:00Z');
  const m = createUrbanpiperMock({ now: () => t, wait: 0 });
  const api = createUrbanpiperApi(m.invoke);
  assert.deepEqual(await m.invoke('urbanpiper-connect', { action: 'status' }), { ok: true, status: { configured: true, connected: false } }, 'wrapped like the function');
  assert.deepEqual(await api.status('l'), { configured: true, connected: false });
  assert.deepEqual(await api.deviceStatus('l'), { ok: true, connected: false, auto_print_receipt: false, default_prep_minutes: null, paused: null, alerts: [] });
  await assert.rejects(api.connect('l', { biz_id: '' }), /business id/);
  await assert.rejects(api.sendMenu('l'), /Connect this site to UrbanPiper first\./);
  await api.connect('l', { biz_id: '777' });
  let s = await api.status('l');
  assert.equal(s.connected, true);
  assert.equal(s.own_key, false);
  assert.deepEqual(s.platforms.map((p) => [p.code, p.name, p.state]), [['deliveroo', 'Deliveroo', 'live'], ['ubereats', 'Uber Eats', 'not_linked'], ['justeat', 'Just Eat', 'waiting']]);
  for (const p of s.platforms) {
    assert.ok(['waiting', 'live', 'paused', 'not_linked'].includes(p.state));
    for (const k of ['ordering', 'last_action', 'last_action_ok', 'reason', 'editable', 'updated_at']) assert.ok(k in p, k);
  }
  assert.equal(s.policy.alcohol_category_ids, null);
  assert.equal(s.menu.auto, true);
  const ds = await api.deviceStatus('l');
  assert.deepEqual({ ...ds, alerts: undefined }, { ok: true, connected: true, auto_print_receipt: true, default_prep_minutes: 15, paused: null, alerts: undefined });
  assert.deepEqual(ds.alerts.map((a) => [a.kind, a.message]), [['platform_off', 'Uber Eats has switched your store off. Check it in UrbanPiper.']], 'plain sentences naming the platform');

  // stock before any menu: the function's skip sentence
  assert.deepEqual(await api.resyncStock('l'), { ok: true, skipped: 'Send the menu to UrbanPiper first.' });

  // alcohol not set: every item asks; once set, none do
  let pv = await api.previewMenu('l');
  assert.equal(pv.warnings.filter((w) => w.code === 'alcohol_unknown').length, 4);
  await api.setPolicy('l', { alcohol_category_ids: ['cat-beer'], auto_menu: false });
  s = await api.status('l');
  assert.deepEqual(s.policy.alcohol_category_ids, ['cat-beer']);
  assert.equal(s.menu.auto, false);
  pv = await api.previewMenu('l');
  assert.equal(pv.warnings.filter((w) => w.code === 'alcohol_unknown').length, 0);

  await api.sendMenu('l');
  s = await api.status('l');
  assert.deepEqual([s.menu.state, s.menu.step], ['waiting', 'master']);
  await assert.rejects(api.sendMenu('l'), /A menu is on its way to UrbanPiper already\. Wait for it to finish\./);
  t += 1500;
  assert.equal((await api.status('l')).menu.step, 'store');
  t += 1500;
  s = await api.status('l');
  assert.equal(s.menu.state, 'failed');
  assert.ok(s.menu.errors.length >= 1 && s.menu.errors.every((e) => e.name && e.message));
  await api.sendMenu('l');
  t += 3000;
  s = await api.status('l');
  assert.deepEqual([s.menu.state, s.menu.step], ['done', 'publish']);
  assert.deepEqual(Object.keys(s.menu.publish), ['deliveroo', 'ubereats', 'justeat']);

  const refs = await api.menuRefs('l');
  assert.ok(refs.rows.length > 0 && refs.rows.every((r) => r.kind && r.name && r.ref && r.local_id));
  await api.setPolicy('l', { auto_accept: { ubereats: true } });
  assert.deepEqual((await api.status('l')).policy.auto_accept, { ubereats: true });
  await api.resyncStock('l');
  s = await api.status('l');
  assert.ok(s.stock.last_push_at);
  assert.deepEqual(Object.keys(s.stock.errors[0]), ['ref', 'name', 'platform', 'platform_name', 'message', 'at']);
  assert.equal(s.stock.errors[0].message, 'Uber Eats did not change Lager: Item not found on the store.', 'the server sentence, whole');

  const paused = await api.pause('l', { minutes: 15, platforms: ['deliveroo'] });
  assert.deepEqual(Object.keys(paused).sort(), ['ok', 'paused', 'request_id']);
  assert.deepEqual(Object.keys(paused.paused), ['until', 'platforms', 'at']);
  s = await api.status('l');
  assert.equal(s.platforms.find((p) => p.code === 'deliveroo').state, 'paused');
  assert.deepEqual((await api.deviceStatus('l')).paused.platforms, ['deliveroo']);
  t += 16 * 60_000;
  s = await api.status('l');
  assert.equal(s.paused, null, 'a timed pause runs out');
  assert.equal(s.platforms.find((p) => p.code === 'deliveroo').state, 'live');
  await api.pause('l', {});
  assert.equal((await api.status('l')).paused.until, null);
  assert.equal((await api.resume('l')).paused, null);

  const saved = await api.saveStore('l', { name: 'Site', city: 'Town', platforms: ['deliveroo', 'doordash'], timings: [] });
  assert.equal(saved.warnings[0].code, 'store_timings');
  await assert.rejects(api.saveStore('l', { name: '', city: '', platforms: [] }), /site name/);
  assert.deepEqual((await api.status('l')).platforms.map((p) => [p.code, p.state]), [['deliveroo', 'live'], ['doordash', 'waiting']]);

  await api.disconnect('l');
  assert.equal((await api.status('l')).connected, false);
  const cats = m.categories.map((c) => c.id);
  for (const id of m.challenge21Ids) assert.ok(cats.includes(id));
});
