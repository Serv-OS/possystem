/**
 * urbanpiperClient.test.js: the UrbanPiper HTTP client (supabase/functions/_shared/urbanpiper.ts),
 * driven with a fake fetch and a fake sleep. Run: `node --test "src/lib/urbanpiper/*.test.js"`.
 *
 * Headers on every call, every endpoint's method and path, 429 (empty body, no Retry-After) backed
 * off by us with at most 3 tries, errors carry UrbanPiper's message and never the key.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { createUrbanPiperClient, UrbanPiperError, isAlreadyInStatus, LOCKOUT_MS, MAX_ATTEMPTS, UP_STAGING_URL } from '../../../supabase/functions/_shared/urbanpiper.ts';

const DOCS = JSON.parse(fs.readFileSync(new URL('./fixtures/docs_webhooks.json', import.meta.url), 'utf8'));
const KEY = 'k3y-made-up-123456';
const CREDS = { baseUrl: `${UP_STAGING_URL}/`, username: 'servos-api', apiKey: KEY, bizId: 1463290724 };

const res = (status, body) => ({ status, text: async () => (body == null ? '' : (typeof body === 'string' ? body : JSON.stringify(body))) });
function fake(answers) {
  const calls = [];
  const sleeps = [];
  const queue = [...answers];
  return {
    calls, sleeps,
    fetch: async (url, init) => {
      calls.push({ url, ...init, body: init.body === undefined ? undefined : JSON.parse(init.body) });
      const next = queue.shift();
      if (next instanceof Error) throw next;
      return next || res(200, { status: 'success' });
    },
    sleep: async (ms) => { sleeps.push(ms); },
  };
}
const client = (f, opts = {}) => createUrbanPiperClient(CREDS, { fetch: f.fetch, sleep: f.sleep, ...opts });

test('every request carries apikey <user>:<key> and X-UPR-Biz-Id, JSON in and out', async () => {
  const f = fake([res(200, { status: 'success', reference: 'r1' })]);
  const out = await client(f).upsertStores([{ ref_id: 'loc-0001' }]);
  assert.deepEqual(out, { status: 'success', reference: 'r1' });
  const c = f.calls[0];
  assert.equal(c.url, 'https://pos-int.urbanpiper.com/external/api/v1/stores/', 'trailing slash on the base is dropped, the path keeps its own');
  assert.equal(c.method, 'POST');
  assert.equal(c.headers.Authorization, `apikey servos-api:${KEY}`);
  assert.equal(c.headers['X-UPR-Biz-Id'], '1463290724');
  assert.equal(c.headers['Content-Type'], 'application/json');
  assert.deepEqual(c.body, { stores: [{ ref_id: 'loc-0001' }] });
});

test('every endpoint we use: method and path from the docs', async () => {
  const f = fake([]);
  const up = client(f);
  await up.pushMenu('-1', { items: [] });
  await up.pushMenu('ops loc/1', { items: [] });
  await up.storeAction({ location_ref_id: 'l', platforms: ['deliveroo'], action: 'disable' });
  await up.publishMenu('l', ['deliveroo']);
  await up.toggleStock({ location_ref_id: 'l', item_ref_ids: ['a'], action: 'disable' });
  await up.updateOrderStatus(452345, { new_status: 'Acknowledged' });
  await up.updatePrepTime(452345, 10);
  await up.setOrderReference(452345, 'UP-452345');
  await up.createWebhook({ event_type: 'order_placed' });
  await up.listWebhooks();
  await up.getWebhook(36);
  await up.updateWebhook(36, { active: true });
  await up.deactivateWebhook(36, DOCS.get_response);
  await up.retryOrderWebhooks(DOCS.retry_request);
  assert.deepEqual(f.calls.map((c) => `${c.method} ${c.url.replace(UP_STAGING_URL, '')}`), [
    'POST /external/api/v1/inventory/locations/-1/',
    'POST /external/api/v1/inventory/locations/ops%20loc%2F1/',
    'POST /hub/api/v1/location/',
    'POST /hub/api/v1/location/',
    'POST /hub/api/v1/items/',
    'PUT /external/api/v1/orders/452345/status/',
    'PUT /external/api/v1/orders/452345/prep-time/',
    'PUT /external/api/v1/orders/452345/',
    'POST /external/api/v1/webhooks/',
    'GET /external/api/v1/webhooks/',
    'GET /external/api/v1/webhooks/36/',
    'PUT /external/api/v1/webhooks/36/',
    'PUT /external/api/v1/webhooks/36/',
    'POST /external/api/v1/webhooks/retry/',
  ]);
  assert.deepEqual(f.calls[3].body, { location_ref_id: 'l', platforms: ['deliveroo'], action: 'publish' });
  assert.deepEqual(f.calls[6].body, { prep_time_mins: 10 });
  assert.deepEqual(f.calls[7].body, { reference_id: 'UP-452345' });
  assert.equal(f.calls[12].body.active, false, 'no DELETE in the docs: a webhook is turned off');
  assert.equal(f.calls[12].body.url, DOCS.get_response.url);
  assert.equal(f.calls[9].body, undefined, 'a GET sends no body');
  await assert.rejects(() => up.updatePrepTime(1, 0), /not 0/);
});

test('429 with no body: we wait the endpoint\'s lockout and try again, 3 tries at most', async () => {
  const f = fake([res(429, null), res(429, null), res(200, { status: 'success', reference: 'm1' })]);
  const out = await client(f).pushMenu('-1', {});
  assert.equal(out.reference, 'm1');
  assert.deepEqual(f.sleeps, [LOCKOUT_MS.menu, LOCKOUT_MS.menu], 'menu lockout is 5 seconds');
  assert.equal(MAX_ATTEMPTS, 3);
  const g = fake([res(429, null), res(429, null), res(429, null), res(200, {})]);
  await assert.rejects(() => client(g).pushMenu('-1', {}), (e) => e instanceof UrbanPiperError && e.status === 429 && e.code === 'rate_limited' && e.retryAfterMs === 5000);
  assert.equal(g.calls.length, 3, 'never a fourth try');
});

test('a lockout longer than the call\'s budget is not slept: the error says when to try again', async () => {
  const f = fake([res(429, ''), res(200, {})]);
  await assert.rejects(() => client(f, { rateLimitBudgetMs: 10_000 }).updateOrderStatus(1, { new_status: 'Food Ready' }), (e) => e.code === 'rate_limited' && e.retryAfterMs === 60_000);
  assert.deepEqual(f.sleeps, []);
  assert.equal(f.calls.length, 1);
  // the replay API (2 calls an hour) is never tried twice
  const g = fake([res(429, null), res(200, {})]);
  await assert.rejects(() => client(g).retryOrderWebhooks(DOCS.retry_request), (e) => e.status === 429);
  assert.equal(g.calls.length, 1);
});

test('5xx and network errors are tried again where a repeat is harmless; creating a webhook is never repeated', async () => {
  const f = fake([res(500, { status: 'error', message: 'Sorry, this request could not be processed. Please try again later.' }), new Error('reset'), res(200, { status: 'success', reference_id: 't1' })]);
  assert.equal((await client(f).toggleStock({})).reference_id, 't1');
  assert.equal(f.calls.length, 3);
  const g = fake([res(500, null), res(200, {})]);
  await assert.rejects(() => client(g).createWebhook({}), (e) => e.status === 500);
  assert.equal(g.calls.length, 1, 'a second try could make a second webhook');
  const h = fake([new Error('down'), new Error('down'), new Error('down')]);
  await assert.rejects(() => client(h).listWebhooks(), (e) => e.code === 'network' && /could not be reached/.test(e.message));
});

test('errors carry UrbanPiper\'s message and code; the key never appears', async () => {
  const f = fake([res(400, { status: 'error', message: 'Platform not associated with business/ Invalid platform' })]);
  await assert.rejects(() => client(f).storeAction({}), (e) => e instanceof UrbanPiperError && e.status === 400 && e.message === 'UrbanPiper 400: Platform not associated with business/ Invalid platform');
  const g = fake([res(401, null)]);
  await assert.rejects(() => client(g).listWebhooks(), (e) => e.status === 401 && /refused the API key or the business id/.test(e.message));
  // an answer that echoes the key is masked
  const h = fake([res(400, { status: 'error', message: `bad header apikey servos-api:${KEY}` })]);
  await assert.rejects(() => client(h).listWebhooks(), (e) => !e.message.includes(KEY) && !JSON.stringify({ m: e.message, s: e.stack }).includes(KEY));
  // a 200 that says error is an error
  const i = fake([res(200, { status: 'error', message: 'Invalid location reference' })]);
  await assert.rejects(() => client(i).storeAction({}), /Invalid location reference/);
  const j = fake([res(400, DOCS.prep_time_refused)]);
  await assert.rejects(() => client(j).updatePrepTime(1, 5), (e) => e.code === 'err_aggregator_refused');
});

test('status updates are idempotent: already in that status, or ignored because the store marks ready itself, is a success', async () => {
  const f = fake([res(400, DOCS.status_already_error)]);
  const out = await client(f).updateOrderStatus(452345, { new_status: 'Completed' });
  assert.equal(out.already, true);
  const g = fake([res(400, { status: 'error', message: 'Order state updated ignored.' })]);
  assert.equal((await client(g).updateOrderStatus(1, { new_status: 'Food Ready' })).ignored, true);
  const h = fake([res(400, { status: 'error', message: "Please 'acknowledge' the order first", err_code: 'err_order_missing_ack' })]);
  await assert.rejects(() => client(h).updateOrderStatus(1, { new_status: 'Food Ready' }), (e) => e.code === 'err_order_missing_ack');
  assert.equal(isAlreadyInStatus(new UrbanPiperError('x', 400, 'err_order_already_in_status', null)), true);
  assert.equal(isAlreadyInStatus(new Error('x')), false);
});

test('credentials are checked up front and the address must be https', () => {
  assert.throws(() => createUrbanPiperClient({ ...CREDS, baseUrl: 'http://pos-int.urbanpiper.com' }), /https/);
  assert.throws(() => createUrbanPiperClient({ ...CREDS, apiKey: '' }), /API user name and key/);
  assert.throws(() => createUrbanPiperClient({ ...CREDS, bizId: '' }), /Biz Id/);
  assert.ok(createUrbanPiperClient({ ...CREDS, baseUrl: 'http://localhost:8080' }));
});
