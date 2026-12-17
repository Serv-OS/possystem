/**
 * urbanpiperEdge.test.js: THE URBANPIPER EDGE FUNCTIONS ARE RUN, NOT ONLY READ.
 *
 * The seven urbanpiper-* functions are bundled with the rolldown vite brings (the pattern of
 * payments/readerLockReplay.test.js), their supabase-js import is pointed at an in memory database
 * (upEdgeMockDb.js) and fetch is replaced by a fake UrbanPiper that refuses anything it does not
 * script. Nothing leaves this process: no live database, no UrbanPiper.
 *
 * Covered: the BUILD.md worked example end to end (webhook in, queue row, Ready sends Acknowledged
 * then Food Ready, Collected sends Completed, the sale books once by its fixed id), a platform cancel,
 * an edited order, a duplicate webhook, a wrong secret (401, nothing stored), a device of another site
 * (refused), a menu push for a one site venue (own ids as refs) and for a Multi site menu venue
 * (central ids as refs, and an order mapped back to the site's own ids), 86 of an item reaching its
 * option, the reconcile run (a lost event, a menu that never got its callback, a failed status push).
 */

import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { db, rows, users, rpcs, resetDb } from './upEdgeMockDb.js';
import { CATS, GROUPS, INSTRUCTIONS, ITEMS } from './menuFixture.js';
import { channelCheckId } from '../../../supabase/functions/_shared/deliveryApp.js';
import { buildChannelCloseFields } from '../channelMoney.js';
import { channelVisible } from '../channelMenu.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const MOCK_DB_URL = new URL('./upEdgeMockDb.js', import.meta.url).href;
const SERVICE = 'test-service-role';
const OPS_URL = 'https://ops.mock.invalid';
const UP_URL = 'https://up.mock.invalid';
const SECRET = 'test-webhook-secret-0123456789';
const ENV = {
  SUPABASE_URL: OPS_URL, SUPABASE_SERVICE_ROLE_KEY: SERVICE,
  URBANPIPER_BASE_URL: UP_URL, URBANPIPER_API_USERNAME: 'partner-user', URBANPIPER_API_KEY: 'partner-key-not-real',
  URBANPIPER_WEBHOOK_SECRET: SECRET,
};
const NO_DASH = /[\u2013\u2014]/;

let served = null;
let background = [];
globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => { served = h; } };
globalThis.EdgeRuntime = { waitUntil: (p) => { background.push(p); } };

// a clock we can move forward (the menu's 5 second gap, the 10 minute wait)
const realNow = Date.now.bind(Date);
let offset = 0;
Date.now = () => realNow() + offset;
const advance = (ms) => { offset += ms; };

// -- the fake UrbanPiper ------------------------------------------------------
const upCalls = [];
const upFail = {};     // path regex source -> { status, body }
let refSeq = 0;
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url));
  if (u.origin === OPS_URL) return new Response('[]', { status: 200 });   // the second step switch read
  if (u.origin !== UP_URL) throw new Error(`test fetch: refused ${url}`);
  const call = { method: init.method || 'GET', path: u.pathname, body: init.body ? JSON.parse(init.body) : null, headers: init.headers || {} };
  upCalls.push(call);
  for (const [re, ans] of Object.entries(upFail)) if (new RegExp(re).test(`${call.method} ${call.path}`)) return new Response(JSON.stringify(ans.body ?? { status: 'error', message: 'nope' }), { status: ans.status ?? 500 });
  const ok = (b) => new Response(JSON.stringify(b), { status: 200 });
  if (/^\/external\/api\/v1\/inventory\/locations\//.test(call.path)) return ok({ status: 'success', reference: `ref-menu-${++refSeq}` });
  if (call.path === '/hub/api/v1/location/') return ok({ status: 'success', reference_id: `ref-loc-${++refSeq}` });
  if (call.path === '/hub/api/v1/items/') return ok({ status: 'success', reference_id: `ref-items-${++refSeq}` });
  if (/^\/external\/api\/v1\/orders\/\d+\/status\/$/.test(call.path)) return ok({ status: 'success', message: 'Status updated' });
  if (call.path === '/external/api/v1/webhooks/' && call.method === 'GET') return ok([]);
  if (call.path === '/external/api/v1/webhooks/' && call.method === 'POST') return ok({ status: 'success', webhook_id: ++refSeq });
  if (call.path === '/external/api/v1/stores/') return ok({ status: 'success', reference: `ref-store-${++refSeq}` });
  if (call.path === '/external/api/v1/webhooks/retry/') return ok({ status: 'success', reference_id: `ref-retry-${++refSeq}` });
  throw new Error(`test fetch: UrbanPiper has no ${call.method} ${call.path}`);
};

// -- load the seven real functions --------------------------------------------
const require = createRequire(import.meta.url);
const { build } = await import(pathToFileURL(createRequire(require.resolve('vite/package.json')).resolve('rolldown')).href);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'servos-up-edge-'));
const fns = {};
async function loadFunction(name) {
  const file = path.join(tmp, `${name}.bundle.mjs`);
  await build({ cwd: ROOT, input: path.join(ROOT, 'supabase/functions', name, 'index.ts'), external: [/^https:\/\//], output: { file, format: 'esm' }, logLevel: 'warn' });
  const src = fs.readFileSync(file, 'utf8');
  const swapped = src.replace(/["']https:\/\/esm\.sh\/@supabase\/supabase-js@2["']/g, JSON.stringify(MOCK_DB_URL));
  assert.notEqual(swapped, src, `${name}: the supabase-js import was not found`);
  assert.ok(!/from\s+["']https:\/\//.test(swapped), `${name}: a remote import is left`);
  fs.writeFileSync(file, swapped);
  served = null;
  await import(pathToFileURL(file).href);
  assert.equal(typeof served, 'function', `${name}: no Deno.serve`);
  return served;
}
before(async () => {
  for (const n of ['urbanpiper-webhook', 'urbanpiper-order-status', 'urbanpiper-stock-push', 'urbanpiper-menu-push', 'urbanpiper-connect', 'urbanpiper-store-toggle', 'urbanpiper-reconcile']) {
    fns[n] = await loadFunction(n);
  }
});
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); globalThis.fetch = realFetch; Date.now = realNow; });

const settle = async () => {
  for (let i = 0; i < 10 && background.length; i++) { const b = background; background = []; await Promise.all(b); }
};
async function call(fn, body, { token = SERVICE, headers = {} } = {}) {
  const res = await fns[fn](new Request(`${OPS_URL}/functions/v1/${fn}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body),
  }));
  const text = await res.text();
  await settle();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}
const hook = (eventCode, body, { secret = SECRET, biz = '1463290724', raw = null } = {}) => fns['urbanpiper-webhook'](new Request(`${OPS_URL}/functions/v1/urbanpiper-webhook`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-UPR-Event-Type': String(eventCode), 'X-UPR-Biz-Id': biz, ...(secret != null ? { 'x-servos-webhook-secret': secret } : {}) },
  body: raw ?? JSON.stringify(body),
})).then(async (r) => { const t = await r.text(); await settle(); return { status: r.status, body: t ? JSON.parse(t) : null }; });

const fixture = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));

// -- the scripted world -------------------------------------------------------
const L1 = '11111111-1111-4111-8111-111111111111';   // one site, UK, own ids
const L2 = '22222222-2222-4222-8222-222222222222';   // on the Multi site menu, central ids
const L3 = '33333333-3333-4333-8333-333333333333';   // another site (its device must be refused at L1)
const DEVICE_L1 = 'tok-device-l1', DEVICE_L3 = 'tok-device-l3', STAFF = 'tok-staff', STRANGER = 'tok-stranger';

const v2 = (id) => (id == null ? id : `v2-${id}`);
const c2 = (id) => `c-${id}`;
function seedMenu(loc, rename = (x) => x) {
  for (const c of CATS) rows('menu_categories').push({ ...c, id: rename(c.id), parent_id: c.parent_id ? rename(c.parent_id) : null, location_id: loc });
  for (const it of ITEMS) {
    rows('menu_items').push({
      ...structuredClone(it), id: rename(it.id), parent_id: it.parent_id ? rename(it.parent_id) : undefined, cat: rename(it.cat), location_id: loc,
      assigned_modifier_groups: (it.assigned_modifier_groups || []).map((a) => ({ groupId: rename(a.groupId) })),
    });
  }
  for (const g of GROUPS) {
    rows('modifier_groups').push({
      ...structuredClone(g), id: rename(g.id), location_id: loc,
      options: g.options.map((o) => ({ ...o, id: rename(o.id), ...(o.itemId ? { itemId: rename(o.itemId) } : {}), ...(o.subGroupId ? { subGroupId: rename(o.subGroupId) } : {}) })),
    });
  }
  rows('config_pushes').push({ location_id: loc, snapshot: { instructionGroupDefs: INSTRUCTIONS }, created_at: new Date(Date.now()).toISOString() });
}
function seedMsmMaps(loc) {
  for (const it of ITEMS) rows('msm_product_sites').push({ product_id: c2(it.id), location_id: loc, venue_item_id: v2(it.id) });
  for (const c of CATS) rows('msm_category_sites').push({ category_id: c2(c.id), location_id: loc, venue_category_id: v2(c.id) });
  for (const g of GROUPS) {
    rows('msm_modifier_group_sites').push({ group_id: c2(g.id), location_id: loc, venue_group_id: v2(g.id) });
    for (const o of g.options) rows('msm_modifier_option_sites').push({ option_id: c2(o.id), location_id: loc, venue_option_id: v2(o.id) });
  }
}

beforeEach(() => {
  resetDb();
  background = [];
  upCalls.length = 0;
  for (const k of Object.keys(upFail)) delete upFail[k];
  offset += 60 * 60_000;   // every test starts well past the last one's menu call
  rows('locations').push({ id: L1, timezone: 'Europe/London', currency: 'GBP', org_id: 'org-1' }, { id: L2, timezone: 'Europe/London', currency: 'GBP', org_id: 'org-2' }, { id: L3, timezone: 'Europe/London', currency: 'GBP', org_id: 'org-3' });
  rows('urbanpiper_connections').push(
    { ...connDefaults(), location_id: L1, biz_id: '1463290724', store_ref: 'loc-0001', store: { name: 'Bean Corner Central', platforms: ['deliveroo', 'ubereats'] } },
    { ...connDefaults(), location_id: L2, biz_id: '1463290799', store_ref: 'loc-msm-2', store: { name: 'Site Two', platforms: ['deliveroo'] } },
  );
  rows('fence_state').push({ key: 'file_a' });
  rows('devices').push({ id: 'd1', device_uid: 'uid-dev-l1', location_id: L1, status: 'active', bound_via: 'claim' }, { id: 'd3', device_uid: 'uid-dev-l3', location_id: L3, status: 'active', bound_via: 'claim' });
  users[DEVICE_L1] = { id: 'uid-dev-l1', is_anonymous: true };
  users[DEVICE_L3] = { id: 'uid-dev-l3', is_anonymous: true };
  users[STAFF] = { id: 'uid-staff', is_anonymous: false };
  users[STRANGER] = { id: 'uid-stranger', is_anonymous: false };
  rows('user_locations').push({ user_id: 'uid-staff', location_id: L1 }, { user_id: 'uid-staff', location_id: L2 });
  rpcs.urbanpiper_menu_fingerprint = ({ p_location_id }) => `fp-${p_location_id}-${rows('menu_items').filter((r) => r.location_id === p_location_id).map((r) => r.pricing?.delivery).join(',')}`;
});
function connDefaults() {
  return {
    status: 'connected', store_state: 'none', platforms: {}, menu_state: 'none', menu_errors: [], menu_warnings: [], menu_counts: {}, menu_publish: {},
    stock_errors: [], stock_dirty: false, platform_accepts: {}, default_prep_minutes: 15, auto_print_receipt: true, menu_ids: [], webhooks: {}, auto_menu: true,
    alcohol_category_ids: ['cat-bar'],
  };
}
const conn = (loc) => rows('urbanpiper_connections').find((c) => c.location_id === loc);
const queueRow = (ref) => rows('order_queue').find((r) => r.ref === ref);
const link = (ref) => rows('urbanpiper_order_links').find((r) => r.ref === ref);
const statusCalls = () => upCalls.filter((c) => /\/status\/$/.test(c.path)).map((c) => c.body.new_status);

// -- 1. the worked example ----------------------------------------------------

test('BUILD.md worked example: Deliveroo order in, Ready, Collected, the sale books once', async () => {
  const order = fixture('hand_deliveroo_worked_example.json');
  const r = await hook(18, order);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { order_ref_id: 'UP-7700001' }, 'order_placed answers our order id');

  const row = queueRow('UP-7700001');
  assert.ok(row, 'one order_queue row');
  assert.equal(rows('order_queue').length, 1);
  assert.equal(row.location_id, L1);
  assert.equal(row.source, 'delivery_app');
  assert.equal(row.status, 'prep', 'Deliveroo accepts on its own tablet: straight to the kitchen');
  assert.equal(row.total, 11.5);
  assert.equal(row.customer.provider, 'urbanpiper');
  assert.equal(row.customer.channel, 'Deliveroo');
  assert.equal(row.customer.paid, true);
  assert.equal(row.customer.collectionCode, '4417');
  assert.deepEqual(row.items.map((i) => [i.itemId, i.qty, i.mods.map((m) => m.label)]), [['item-flat-white', 1, []], ['item-flat-white', 1, ['Oat milk']], ['item-bacon-roll', 1, []]]);
  assert.ok(row.sent_at, 'a new row is stamped as sent');
  // only the QueueSync safe columns are written
  assert.deepEqual(Object.keys(row).filter((k) => !['ref', 'location_id', 'type', 'customer', 'items', 'total', 'status', 'source', 'is_asap', 'collection_time', 'created_at', 'sent_at'].includes(k)), []);
  const l = link('UP-7700001');
  assert.equal(l.up_order_id, '7700001');
  assert.equal(l.channel, 'deliveroo');
  assert.equal(l.platform_accepted, true);
  assert.equal(l.delivery_type, 'partner');
  const ev = rows('urbanpiper_events');
  assert.equal(ev.length, 1);
  assert.equal(ev[0].status, 'processed');
  assert.ok(ev[0].processed_at);
  // CRM: the real name, the urbanpiper source, one visit
  const cust = rows('customers');
  assert.equal(cust.length, 1);
  assert.equal(cust[0].name, 'Alex S');
  assert.equal(cust[0].source, 'urbanpiper:Deliveroo');
  assert.equal(rows('customer_locations')[0].visit_count, 1);

  // Ready from the POS (a paired device of this site): Acknowledged first, then Food Ready
  const ready = await call('urbanpiper-order-status', { ops_location_id: L1, ref: 'UP-7700001', action: 'ready' }, { token: DEVICE_L1 });
  assert.equal(ready.status, 200, JSON.stringify(ready.body));
  assert.deepEqual(ready.body.sent, ['Acknowledged', 'Food Ready']);
  assert.deepEqual(ready.body.ignored, ['Acknowledged'], 'Deliveroo does not act on Acknowledged: said so');
  assert.deepEqual(statusCalls(), ['Acknowledged', 'Food Ready']);
  assert.ok(upCalls.every((c) => c.headers.Authorization === 'apikey partner-user:partner-key-not-real' && c.headers['X-UPR-Biz-Id'] === '1463290724'));
  assert.equal(link('UP-7700001').pushed_status, 'Food Ready');

  // Collected: Completed. Again: nothing more is sent
  const coll = await call('urbanpiper-order-status', { ops_location_id: L1, ref: 'UP-7700001', action: 'collected' }, { token: DEVICE_L1 });
  assert.deepEqual(coll.body.sent, ['Completed']);
  const again = await call('urbanpiper-order-status', { ops_location_id: L1, ref: 'UP-7700001', action: 'collected' }, { token: DEVICE_L1 });
  assert.deepEqual(again.body.sent, []);
  assert.equal(again.body.blocked, 'This order is already complete.');
  assert.deepEqual(statusCalls(), ['Acknowledged', 'Food Ready', 'Completed']);

  // The book once rule: the POS books the sale under one fixed id; nothing on the server books it
  assert.equal(channelCheckId(queueRow('UP-7700001')), 'chk-up-UP-7700001');
  assert.equal(rows('closed_checks').length, 0, 'the server never books a sale');
  const f = buildChannelCloseFields(queueRow('UP-7700001'), { menuItems: [] });
  assert.equal(f.total, 11.5);
  assert.equal(f.channelPaid, true);

  // The relay coming again (UrbanPiper after its circuit breaker) changes nothing staff did
  const again2 = await hook(18, { ...order, order: { ...order.order, details: { ...order.order.details, order_state: 'Acknowledged', state: 'Acknowledged' } } });
  assert.deepEqual(again2.body, { order_ref_id: 'UP-7700001' });
  assert.equal(rows('order_queue').length, 1);
  assert.equal(rows('customer_locations')[0].visit_count, 1, 'a visit is counted once');

  // the platform's Completed reaches the link (the order screens count it as collected)
  await hook(60008, { order_id: 7700001, new_state: 'Completed', prev_state: 'Food Ready', timestamp_unix: 1797510000000 });
  assert.equal(link('UP-7700001').up_state, 'Completed');
  assert.equal(queueRow('UP-7700001').status, 'prep', 'staff move the queue row, never the platform');
});

// -- 2. cancels and edits -----------------------------------------------------

test('a platform cancel: the order is cancelled, its sale voided, the cancel alert raised', async () => {
  const order = fixture('hand_ubereats_self_delivery.json');
  order.order.store.merchant_ref_id = 'loc-0001';
  await hook(18, order);
  const ref = 'UP-7700003';
  assert.equal(queueRow(ref).status, 'received', 'Uber Eats is accepted in ServOS');
  rows('closed_checks').push({ id: 'chk-up-UP-7700003', location_id: L1, source: 'delivery_app', status: 'paid' });
  const r = await hook(60008, { order_id: 7700003, new_state: 'Cancelled', prev_state: 'Placed', from_aggregator: true, message: 'Customer cancelled', timestamp_unix: 1797510000000 });
  assert.equal(r.status, 200);
  assert.equal(queueRow(ref).status, 'cancelled');
  assert.equal(rows('closed_checks')[0].status, 'voided');
  const alerts = rows('activity_events');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].severity, 'urgent');
  assert.match(alerts[0].title, /^Uber Eats cancelled order/);
  assert.ok(!NO_DASH.test(alerts[0].title + alerts[0].body));
  assert.equal(link(ref).up_state, 'Cancelled');
});

test('an edited order: the old one is replaced and voided, the new one arrives, no cancel alert', async () => {
  const edited = fixture('hand_grubhub_edited_cash.json');
  edited.order.store.merchant_ref_id = 'loc-0001';
  const first = structuredClone(edited);
  first.order.details.id = 7700050;
  first.order.details.modified_from = null;
  await hook(18, first);
  assert.ok(queueRow('UP-7700050'));
  rows('closed_checks').push({ id: 'chk-up-UP-7700050', location_id: L1, source: 'delivery_app', status: 'paid' });
  // UrbanPiper: the old order Cancelled because it was edited, then the new relay
  await hook(60008, { order_id: 7700050, new_state: 'Cancelled', from_aggregator: true, additional_info: { is_modified: true, modified_to: 7700051 }, timestamp_unix: 1797510000001 });
  await hook(18, edited);
  assert.equal(queueRow('UP-7700050').status, 'cancelled');
  assert.equal(queueRow('UP-7700050').customer.replacedBy, 'UP-7700051');
  assert.ok(queueRow('UP-7700051'));
  assert.equal(link('UP-7700051').modified_from, 'UP-7700050');
  assert.equal(rows('closed_checks')[0].status, 'voided');
  assert.equal(rows('activity_events').length, 0, 'an edit is not a cancel to warn about');
});

test('a duplicate webhook is stored once and makes one order', async () => {
  const order = fixture('hand_deliveroo_worked_example.json');
  const a = await hook(18, order);
  const b = await hook(18, order);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.deepEqual(b.body, { order_ref_id: 'UP-7700001' });
  assert.equal(rows('urbanpiper_events').length, 1);
  assert.equal(rows('order_queue').length, 1);
  assert.equal(rows('customer_locations')[0].visit_count, 1);
  // the same callback twice (byte for byte) too
  const cb = { order_id: 7700001, new_state: 'Food Ready', timestamp_unix: 1 };
  await hook(60008, cb); await hook(60008, cb);
  assert.equal(rows('urbanpiper_events').length, 2);
});

test('a wrong or missing secret: 401 and nothing stored', async () => {
  const order = fixture('hand_deliveroo_worked_example.json');
  for (const secret of ['wrong', null, '', SECRET.slice(0, -1), `${SECRET}x`]) {
    const r = await hook(18, order, { secret });
    assert.equal(r.status, 401, String(secret));
  }
  assert.equal(rows('urbanpiper_events').length, 0);
  assert.equal(rows('order_queue').length, 0);
  // never a 422 (UrbanPiper never retries one): a body that is not JSON is stored and answered 200
  const bad = await hook(60013, null, { raw: '{not json' });
  assert.equal(bad.status, 200);
  assert.equal(rows('urbanpiper_events')[0].status, 'skipped');
});

// -- 3. the fence -------------------------------------------------------------

test('a device of another site is refused; a Back Office login without the site too', async () => {
  await hook(18, fixture('hand_deliveroo_worked_example.json'));
  const other = await call('urbanpiper-order-status', { ops_location_id: L1, ref: 'UP-7700001', action: 'ready' }, { token: DEVICE_L3 });
  assert.equal(other.status, 403);
  assert.equal(other.body.error, 'This device belongs to another site.');
  // the device naming its own site cannot reach another site's order either
  const own = await call('urbanpiper-order-status', { ops_location_id: L3, ref: 'UP-7700001', action: 'ready' }, { token: DEVICE_L3 });
  assert.equal(own.status, 403);
  assert.equal(own.body.error, 'order does not belong to this location');
  const stock = await call('urbanpiper-stock-push', { ops_location_id: L1, changes: [{ id: 'item-oat-milk', available: false }] }, { token: DEVICE_L3 });
  assert.equal(stock.status, 403);
  const stranger = await call('urbanpiper-order-status', { ops_location_id: L1, ref: 'UP-7700001', action: 'ready' }, { token: STRANGER });
  assert.equal(stranger.status, 403);
  // a device may never push the menu or touch the connection
  const menu = await call('urbanpiper-menu-push', { ops_location_id: L1 }, { token: DEVICE_L1 });
  assert.equal(menu.status, 403);
  const none = await call('urbanpiper-connect', { ops_location_id: L1, action: 'status' }, { token: '' });
  assert.equal(none.status, 401);
  assert.equal(statusCalls().length, 0, 'nothing reached UrbanPiper');
});

// -- 4. menu push: one site, own ids ------------------------------------------

async function pushMenuThrough(loc, { storeErrors = [] } = {}) {
  const start = await call('urbanpiper-menu-push', { ops_location_id: loc }, { token: STAFF });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const master = upCalls.find((c) => c.path === '/external/api/v1/inventory/locations/-1/');
  assert.ok(master, 'the master call went first');
  assert.equal(conn(loc).menu_state, 'waiting');
  assert.equal(conn(loc).menu_step, 'master');
  const masterRef = conn(loc).menu_request_id;
  advance(6_000);
  await hook(60013, { reference: masterRef, categories: [], items: [], stats: {} });
  const storeCall = upCalls.find((c) => c.path === `/external/api/v1/inventory/locations/${conn(loc).store_ref}/`);
  assert.ok(storeCall, 'then the store call, after the master callback');
  assert.equal(conn(loc).menu_step, 'store');
  const storeRef = conn(loc).menu_request_id;
  advance(6_000);
  await hook(60013, { reference: storeRef, store: { ref_id: conn(loc).store_ref, id: 4001 }, items: storeErrors, stats: {} });
  return { master: master.body, store: storeCall.body, start: start.body };
}

test('menu push, one site: master then store then publish, own ids as refs, callback errors on the card', async () => {
  seedMenu(L1);
  const preview = await call('urbanpiper-menu-push', { ops_location_id: L1, preview: true }, { token: STAFF });
  assert.equal(preview.body.preview, true);
  assert.ok(preview.body.counts.items > 0);
  assert.equal(upCalls.length, 0, 'a preview sends nothing');

  const { master, store, start } = await pushMenuThrough(L1, { storeErrors: [{ ref_id: 'item-beer', title: 'Pale ale', upipr_status: { error: true, err_msg: 'Price too high' } }] });
  assert.ok(start.request_ids.length === 1);
  const refs = master.items.map((i) => i.ref_id);
  assert.ok(refs.includes('item-flat-white') && refs.includes('item-bacon-roll'));
  assert.ok(!refs.includes('item-not-sold-delivery') && !refs.includes('item-no-delivery') && !refs.includes('item-combo'));
  // the products sent are exactly those the POS shows on the delivery app screen key
  for (const r of refs) assert.equal(channelVisible(ITEMS.find((i) => i.id === r), 'delivery_app'), true, r);
  assert.equal(master.flush_items, false, 'the master never flushes');
  assert.equal(store.flush_items, true, 'the store holds exactly what was sent');
  assert.ok(store.items.every((i) => refs.includes(i.ref_id)));
  const publish = upCalls.find((c) => c.path === '/hub/api/v1/location/');
  assert.deepEqual(publish.body, { location_ref_id: 'loc-0001', platforms: ['deliveroo', 'ubereats'], action: 'publish' });
  const c = conn(L1);
  assert.equal(c.menu_state, 'done');
  assert.equal(c.menu_errors.length, 1);
  assert.equal(c.menu_errors[0].ref, 'item-beer');
  assert.match(c.menu_errors[0].message, /Pale ale: Price too high/);
  // the card reads it
  const st = await call('urbanpiper-connect', { ops_location_id: L1, action: 'status' }, { token: STAFF });
  assert.equal(st.body.status.menu.state, 'done');
  assert.equal(st.body.status.menu.errors[0].ref, 'item-beer');
  assert.equal(JSON.stringify(st.body).includes('partner-key'), false, 'no key in the status');
  // a second push while one is on its way: refused with a sentence
  c.menu_state = 'waiting'; c.menu_step_at = new Date(Date.now()).toISOString();
  const busy = await call('urbanpiper-menu-push', { ops_location_id: L1 }, { token: STAFF });
  assert.equal(busy.status, 409);
  assert.match(busy.body.error, /on its way/);
});

// -- 5. menu push and orders: Multi site menu, central ids --------------------

test('menu push, Multi site menu site: central ids as refs; an order maps back to the site ids', async () => {
  seedMenu(L2, v2);
  seedMsmMaps(L2);
  const { master, store } = await pushMenuThrough(L2);
  const refs = master.items.map((i) => i.ref_id);
  assert.ok(refs.includes(c2('item-flat-white')), 'the central product id');
  assert.ok(!refs.some((r) => r.startsWith('v2-')), 'never the site copy id');
  assert.ok(master.categories.every((cat) => cat.ref_id.startsWith('c-')));
  const milk = master.option_groups.find((g) => g.ref_id === c2('grp-milk'));
  assert.ok(milk.item_ref_ids.includes(c2('item-flat-white')));
  assert.ok(master.options.some((o) => o.ref_id === c2('item-oat-milk')), 'Oat milk the option is Oat milk the product, by its central id');
  assert.ok(store.items.every((i) => i.ref_id.startsWith('c-')));
  assert.equal(conn(L2).menu_state, 'done');

  // an order with central ids reaches the site with its own ids
  const order = fixture('hand_deliveroo_worked_example.json');
  order.order.store.merchant_ref_id = 'loc-msm-2';
  for (const it of order.order.items) {
    it.merchant_id = c2(it.merchant_id);
    for (const o of it.options_to_add) { o.merchant_id = c2(o.merchant_id); o.group.merchant_id = c2(o.group.merchant_id); }
  }
  await hook(18, order, { biz: '1463290799' });
  const row = queueRow('UP-7700001');
  assert.equal(row.location_id, L2);
  assert.deepEqual(row.items.map((i) => i.itemId), ['v2-item-flat-white', 'v2-item-flat-white', 'v2-item-bacon-roll']);
  assert.equal(row.items[1].mods[0].itemId, 'v2-item-oat-milk');
});

// -- 6. stock -----------------------------------------------------------------

test('86 Oat milk on the POS: the option is turned off at UrbanPiper; on a Multi site menu site by its central id', async () => {
  seedMenu(L1);
  await pushMenuThrough(L1);
  upCalls.length = 0;
  const r = await call('urbanpiper-stock-push', { ops_location_id: L1, changes: [{ id: 'item-oat-milk', available: false }] }, { token: DEVICE_L1 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const toggles = upCalls.filter((c) => c.path === '/hub/api/v1/items/');
  assert.ok(toggles.some((t) => t.body.action === 'disable' && (t.body.option_ref_ids || []).includes('item-oat-milk') && t.body.location_ref_id === 'loc-0001'));
  assert.deepEqual(conn(L1).stock_out_ids, ['item-oat-milk']);
  // the same 86 again sends nothing; back in stock enables it
  upCalls.length = 0;
  await call('urbanpiper-stock-push', { ops_location_id: L1, changes: [{ id: 'item-oat-milk', available: false }] }, { token: DEVICE_L1 });
  assert.equal(upCalls.length, 0);
  await call('urbanpiper-stock-push', { ops_location_id: L1, changes: [{ id: 'item-oat-milk', available: true }] }, { token: DEVICE_L1 });
  assert.ok(upCalls.some((t) => t.body.action === 'enable' && (t.body.option_ref_ids || []).includes('item-oat-milk')));

  // Multi site menu
  seedMenu(L2, v2); seedMsmMaps(L2);
  await pushMenuThrough(L2);
  upCalls.length = 0;
  users['tok-staff-2'] = { id: 'uid-staff', is_anonymous: false };
  await call('urbanpiper-stock-push', { ops_location_id: L2, changes: [{ id: 'v2-item-flat-white', available: false }] }, { token: 'tok-staff-2' });
  const t2 = upCalls.find((c) => c.path === '/hub/api/v1/items/');
  assert.deepEqual(t2.body.item_ref_ids, [c2('item-flat-white')]);

  // a failed instant push marks the site for the reconcile run's full resync
  upFail['POST /hub/api/v1/items/'] = { status: 400 };   // 400: not retried inside the call (a 5xx waits 4.5 s)
  const fail = await call('urbanpiper-stock-push', { ops_location_id: L1, changes: [{ id: 'item-bacon-roll', available: false }] }, { token: DEVICE_L1 });
  assert.equal(fail.status, 502);
  assert.equal(conn(L1).stock_dirty, true);
});

// -- 7. the reconcile run -----------------------------------------------------

test('reconcile: a lost event is processed, a failed status push is sent again, a silent menu push gives up after 10 minutes', async () => {
  // an event stored but never processed (the background work was cut)
  rows('urbanpiper_events').push({ id: 900, dedupe_key: 'order_placed:7700001', event_type: 'order_placed', biz_id: '1463290724', location_id: L1, payload: fixture('hand_deliveroo_worked_example.json'), status: 'received', attempts: 0, processed_at: null, received_at: new Date(Date.now() - 60_000).toISOString() });
  // a status push that failed
  upFail['PUT /external/api/v1/orders/7700001/status/'] = { status: 400 };   // 400: not retried inside the call
  const rec1 = await call('urbanpiper-reconcile', {});
  assert.equal(rec1.status, 200, JSON.stringify(rec1.body));
  assert.ok(queueRow('UP-7700001'), 'the lost order arrived');
  assert.equal(rows('urbanpiper_events')[0].status, 'processed');
  const failed = await call('urbanpiper-order-status', { ops_location_id: L1, ref: 'UP-7700001', action: 'ready' }, { token: STAFF });
  assert.equal(failed.status, 502);
  assert.match(failed.body.error, /ServOS will send it again/);
  assert.equal(link('UP-7700001').push_action, 'ready');
  delete upFail['PUT /external/api/v1/orders/7700001/status/'];
  upCalls.length = 0;
  await call('urbanpiper-reconcile', {});
  assert.deepEqual(statusCalls(), ['Acknowledged', 'Food Ready']);
  assert.equal(link('UP-7700001').push_error, null);

  // a menu push whose callback never comes
  seedMenu(L1);
  await call('urbanpiper-menu-push', { ops_location_id: L1 }, { token: STAFF });
  assert.equal(conn(L1).menu_state, 'waiting');
  advance(5 * 60_000);
  await call('urbanpiper-reconcile', {});
  assert.equal(conn(L1).menu_state, 'waiting', 'still inside 10 minutes');
  advance(6 * 60_000);
  await call('urbanpiper-reconcile', {});
  assert.equal(conn(L1).menu_state, 'failed');
  assert.equal(conn(L1).menu_error, 'UrbanPiper did not confirm the menu within 10 minutes. Press Push menu to try again.');

  // a wrong caller
  const no = await call('urbanpiper-reconcile', {}, { token: STAFF });
  assert.equal(no.status, 403);
});

test('reconcile after an outage asks UrbanPiper to send missed orders again, at most twice an hour', async () => {
  conn(L1).last_reconcile_at = new Date(Date.now() - 45 * 60_000).toISOString();
  await call('urbanpiper-reconcile', {});
  const retry = upCalls.filter((c) => c.path === '/external/api/v1/webhooks/retry/');
  assert.equal(retry.length, 1);
  assert.equal(retry[0].body.event_type, 18);
  assert.ok(retry[0].body.end_time - retry[0].body.start_time <= 24 * 60 * 60_000);
  // a second gap soon after: not asked again
  conn(L1).last_reconcile_at = new Date(Date.now() - 45 * 60_000).toISOString();
  await call('urbanpiper-reconcile', {});
  assert.equal(upCalls.filter((c) => c.path === '/external/api/v1/webhooks/retry/').length, 1);
});

// -- 8. connect, store, pause -------------------------------------------------

test('connect keeps the key server side, registers the webhooks with our secret header; pause and resume', async () => {
  const r = await call('urbanpiper-connect', { ops_location_id: L3, action: 'connect', biz_id: '555', api_username: 'own-user', api_key: 'own-key-secret' }, { token: SERVICE });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(JSON.stringify(r.body).includes('own-key-secret'), false, 'the key never comes back');
  assert.equal(conn(L3).api_key, 'own-key-secret');
  const created = upCalls.filter((c) => c.path === '/external/api/v1/webhooks/' && c.method === 'POST');
  assert.equal(created.length, 9);
  assert.ok(created.every((c) => c.body.url === `${OPS_URL}/functions/v1/urbanpiper-webhook` && c.body.headers['x-servos-webhook-secret'] === SECRET));
  assert.ok(created.every((c) => c.headers.Authorization === 'apikey own-user:own-key-secret'), 'the site key is used for its own calls');
  assert.equal(conn(L3).webhooks.ok, true);
  assert.equal(JSON.stringify(conn(L3).webhooks).includes(SECRET), false, 'the secret is not kept in the status');

  users['tok-staff-3'] = { id: 'uid-staff-3', is_anonymous: false };
  rows('user_locations').push({ user_id: 'uid-staff-3', location_id: L3 });
  const bad = await call('urbanpiper-connect', { ops_location_id: L3, action: 'save_store', name: 'Site Three', platforms: ['deliveroo'] }, { token: 'tok-staff-3' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'UrbanPiper needs the site name and town or city.');
  const good = await call('urbanpiper-connect', { ops_location_id: L3, action: 'save_store', name: 'Site Three', city: 'Sampletown', address: '1 Sample Street', zip: 'LS1 1AA', timings: [{ day: 'monday', slots: [{ start: '09:00', end: '17:00' }] }], min_pickup_minutes: 10, platforms: ['deliveroo', 'justeat'] }, { token: 'tok-staff-3' });
  assert.equal(good.status, 200, JSON.stringify(good.body));
  const storeCall = upCalls.find((c) => c.path === '/external/api/v1/stores/');
  assert.equal(storeCall.body.stores[0].ref_id, L3);
  assert.equal(storeCall.body.stores[0].min_pickup_time, 600);
  assert.deepEqual(storeCall.body.stores[0].timings, [{ day: 'monday', slots: [{ start_time: '09:00:00', end_time: '17:00:00' }] }]);
  assert.equal(conn(L3).store_state, 'sending');
  await hook(60014, { reference: storeCall ? rows('urbanpiper_requests').find((q) => q.kind === 'store').reference_id : null, stores: [{ ref_id: L3, name: 'Site Three', upipr_status: { id: 77, action: 'A', error: false } }] }, { biz: '555' });
  assert.equal(conn(L3).store_state, 'done');
  assert.equal(conn(L3).up_store_id, '77');

  const pause = await call('urbanpiper-store-toggle', { ops_location_id: L3, action: 'pause', minutes: 30 }, { token: 'tok-staff-3' });
  assert.equal(pause.status, 200, JSON.stringify(pause.body));
  const toggle = upCalls.filter((c) => c.path === '/hub/api/v1/location/').pop();
  assert.equal(toggle.body.action, 'disable');
  assert.deepEqual(toggle.body.platforms, ['deliveroo', 'justeat']);
  assert.ok(toggle.body.turn_on_at > Date.now());
  assert.deepEqual(conn(L3).paused.platforms, ['deliveroo', 'justeat']);
  await call('urbanpiper-store-toggle', { ops_location_id: L3, action: 'resume' }, { token: 'tok-staff-3' });
  assert.equal(conn(L3).paused, null);

  const pol = await call('urbanpiper-connect', { ops_location_id: L3, action: 'set_policy', platform_accepts: { deliveroo: false }, default_prep_minutes: 25 }, { token: 'tok-staff-3' });
  assert.equal(pol.body.status.policy.platform_accepts.deliveroo, false);
  assert.equal(pol.body.status.policy.platform_accepts.justeat, true);
  assert.equal(pol.body.status.policy.default_prep_minutes, 25);
  const st = pol.body.status;
  for (const k of ['configured', 'connected', 'biz_id', 'store_ref', 'store', 'platforms', 'menu', 'stock', 'policy', 'paused', 'webhooks', 'last_order_at', 'events_waiting']) assert.ok(k in st, k);
  assert.equal(JSON.stringify(st).includes('own-key-secret'), false);
});

// -- 9. what the POS reads and does on a paired device ------------------------

test('POS: device_status for its own site, Pause orders from the POS, accept uses the default prep time plus the delay', async () => {
  const ds = await call('urbanpiper-connect', { ops_location_id: L1, action: 'device_status' }, { token: DEVICE_L1 });
  assert.equal(ds.status, 200, JSON.stringify(ds.body));
  assert.deepEqual(ds.body, { ok: true, connected: true, auto_print_receipt: true, default_prep_minutes: 15, paused: null });
  assert.equal((await call('urbanpiper-connect', { ops_location_id: L1, action: 'device_status' }, { token: DEVICE_L3 })).status, 403);
  assert.equal((await call('urbanpiper-connect', { ops_location_id: L1, action: 'status' }, { token: DEVICE_L1 })).status, 403, 'a device reads nothing else');

  const pause = await call('urbanpiper-store-toggle', { ops_location_id: L1, action: 'pause', minutes: 20 }, { token: DEVICE_L1 });
  assert.equal(pause.status, 200, JSON.stringify(pause.body));
  assert.deepEqual(conn(L1).paused.platforms, ['deliveroo', 'ubereats']);
  assert.equal((await call('urbanpiper-store-toggle', { ops_location_id: L1, action: 'resume' }, { token: DEVICE_L3 })).status, 403);

  // Uber Eats (accepted in ServOS, prep time not adjustable here): the extra is sent only when adjustable
  const order = fixture('hand_doordash_us_pickup.json');
  order.order.store.merchant_ref_id = 'loc-0001';
  await hook(18, order);
  conn(L1).default_prep_minutes = 20;
  const acc = await call('urbanpiper-order-status', { ops_location_id: L1, ref: 'UP-7700002', action: 'accept', delay_minutes: 10 }, { token: DEVICE_L1 });
  assert.deepEqual(acc.body.sent, ['Acknowledged']);
  const ack = upCalls.filter((c) => /\/status\/$/.test(c.path)).pop();
  assert.deepEqual(ack.body, { new_status: 'Acknowledged', extra: { prep_time_mins: 30 } }, 'DoorDash: 20 default + 10 delay');
});

test('platform state is kept apart from the last action: publish and verify never read as live', async () => {
  const sa = (action, platform, status = true) => hook(60015, { action, platform, location_ref_id: 'loc-0001', status, ts_utc: 1797510000000 });
  await sa('publish', 'deliveroo');
  let st = (await call('urbanpiper-connect', { ops_location_id: L1, action: 'status' }, { token: STAFF })).body.status;
  let d = st.platforms.find((p) => p.code === 'deliveroo');
  assert.equal(d.state, 'waiting');
  assert.equal(d.last_action, 'publish');
  await sa('live', 'deliveroo');
  await sa('verify', 'deliveroo');
  st = (await call('urbanpiper-connect', { ops_location_id: L1, action: 'status' }, { token: STAFF })).body.status;
  d = st.platforms.find((p) => p.code === 'deliveroo');
  assert.equal(d.state, 'live');
  assert.equal(d.ordering, true);
  assert.equal(d.last_action, 'verify');
  await sa('disable', 'deliveroo');
  assert.equal(conn(L1).platforms.deliveroo.state, 'paused');
  await sa('enable', 'deliveroo', false);
  assert.equal(conn(L1).platforms.deliveroo.state, 'paused', 'a refused action changes no state');
  await sa('disconnect', 'deliveroo');
  assert.equal(conn(L1).platforms.deliveroo.state, 'not_linked');
  assert.equal(st.platforms.find((p) => p.code === 'ubereats').state, 'waiting', 'never mapped yet');
});

test('two sites of one business: one master menu holds both sites, the second site sends only its store call', async () => {
  const L4 = '44444444-4444-4444-8444-444444444444';
  rows('locations').push({ id: L4, timezone: 'Europe/London', currency: 'GBP', org_id: 'org-1' });
  rows('urbanpiper_connections').push({ ...connDefaults(), location_id: L4, biz_id: '1463290724', store_ref: 'loc-0004', store: { name: 'Site Four', platforms: ['deliveroo'] } });
  rows('user_locations').push({ user_id: 'uid-staff', location_id: L4 });
  seedMenu(L1);
  seedMenu(L4, (x) => (x == null ? x : `s4-${x}`));
  const { master } = await pushMenuThrough(L1);
  const refs = master.items.map((i) => i.ref_id);
  assert.ok(refs.includes('item-flat-white') && refs.includes('s4-item-flat-white'), 'the master holds every site of the business');
  upCalls.length = 0;
  const r = await call('urbanpiper-menu-push', { ops_location_id: L4 }, { token: STAFF });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const menuCalls = upCalls.filter((c) => c.path.startsWith('/external/api/v1/inventory/locations/'));
  assert.deepEqual(menuCalls.map((c) => c.path), ['/external/api/v1/inventory/locations/loc-0004/'], 'the same master is not sent twice');
  assert.ok(menuCalls[0].body.items.every((i) => i.ref_id.startsWith('s4-')), 'the store call holds only its own items');
  assert.equal(conn(L4).menu_step, 'store');
});
