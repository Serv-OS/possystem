// node --test: Stage 4 POS rules for UrbanPiper orders (lib/urbanpiperPos.js) and their wiring.
// 1. An order accepted on the platform's own tablet shows no Accept or Reject, goes straight to the
//    kitchen, and its card says "Accepted on the Deliveroo tablet".
// 2. A status push that answers `blocked` ("Cancel the order on the Deliveroo tablet.") is shown to
//    staff, never dropped; a blocked reject keeps the order.
// 3. Accept keeps the delay pills and sends prep_minutes.
// 4. The Orders screen has a small Pause control for UrbanPiper venues.
// Pure rules and the push router are called; the screens and the store (which node cannot load)
// are read as text, the way the other wiring tests do.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  needsDeliveryDecision, isPlatformAccepted, platformAcceptedText, acceptPrepMinutes, blockedSentence,
  PAUSE_CHOICES, pauseBody, resumeBody, activePause, pausedWords, NEW_STATUSES,
} from './urbanpiperPos.js';
import {
  createDeliveryAppPush, upStockChanges, urbanpiperPrepKey, urbanpiperPausedKey,
} from './deliveryAppRouter.js';
import { upOrderToQueueRow, upStatusForAction } from '../../supabase/functions/_shared/urbanpiper-map.ts';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const fixture = (n) => JSON.parse(readFileSync(new URL(`./urbanpiper/fixtures/${n}`, import.meta.url), 'utf8'));

const UP = (over = {}) => ({
  ref: 'UP-90001', source: 'delivery_app', type: 'delivery', status: 'received',
  customer: { channel: 'Uber Eats', provider: 'urbanpiper', paid: true, ...(over.customer || {}) },
  ...Object.fromEntries(Object.entries(over).filter(([k]) => k !== 'customer')),
});

// ── 1. tablet accepted orders ────────────────────────────────────────────────

test('a new delivery app order waits for Accept; one accepted on the platform tablet never does', () => {
  assert.equal(needsDeliveryDecision(UP()), true);
  assert.equal(needsDeliveryDecision(UP({ status: 'new' })), true);
  assert.equal(needsDeliveryDecision(UP({ status: null })), true, 'a popup that has no status yet still asks');
  for (const s of ['prep', 'ready', 'collected', 'cancelled']) assert.equal(needsDeliveryDecision(UP({ status: s })), false, s);
  const tablet = UP({ customer: { channel: 'Deliveroo', platformAccepted: true } });
  assert.equal(needsDeliveryDecision(tablet), false, 'even if a row ever came in still received');
  assert.equal(needsDeliveryDecision({ ...tablet, status: 'prep' }), false);
  // HubRise orders behave as before; other sources never ask.
  assert.equal(needsDeliveryDecision({ ref: 'HR-1', source: 'hubrise', status: 'received', customer: {} }), true);
  assert.equal(needsDeliveryDecision({ ref: 'OL-1', source: 'online', status: 'received', customer: { platformAccepted: true } }), false);
  assert.equal(needsDeliveryDecision(null), false);
  assert.ok(Object.isFrozen(NEW_STATUSES));
});

test('the card line names the platform: "Accepted on the Deliveroo tablet"', () => {
  assert.equal(platformAcceptedText(UP({ customer: { channel: 'Deliveroo', platformAccepted: true } })), 'Accepted on the Deliveroo tablet');
  assert.equal(platformAcceptedText(UP({ customer: { channel: 'Just Eat', platformAccepted: true } })), 'Accepted on the Just Eat tablet');
  assert.equal(platformAcceptedText(UP({ customer: { channel: '', platformAccepted: true } })), 'Accepted on the delivery app tablet');
  assert.equal(platformAcceptedText(UP()), null, 'accepted in ServOS: no line');
  assert.equal(platformAcceptedText({ source: 'online', customer: { platformAccepted: true, channel: 'Deliveroo' } }), null);
  assert.equal(isPlatformAccepted({ source: 'delivery_app', platformAccepted: true }), true, 'the popup alert shape');
});

test('Stage 2 ingest: the worked example (Deliveroo) arrives accepted, at prep, with no Accept; DoorDash waits', () => {
  const roo = upOrderToQueueRow(fixture('hand_deliveroo_worked_example.json'), { locationId: 'loc-ops-1', timeZone: 'Europe/London', phoneRegion: 'GB' }).row;
  assert.equal(roo.customer.platformAccepted, true);
  assert.equal(roo.status, 'prep');
  assert.equal(needsDeliveryDecision(roo), false);
  assert.equal(platformAcceptedText(roo), 'Accepted on the Deliveroo tablet');
  const dd = upOrderToQueueRow(fixture('hand_doordash_us_pickup.json'), { locationId: 'loc-ops-1', timeZone: 'America/Denver', phoneRegion: 'US' }).row;
  assert.equal(dd.customer.platformAccepted, false);
  assert.equal(needsDeliveryDecision(dd), true, 'DoorDash orders are accepted in ServOS');
  assert.equal(platformAcceptedText(dd), null);
  // The venue setting flips it: Deliveroo accepted in ServOS waits for Accept.
  const rooInServos = upOrderToQueueRow(fixture('hand_deliveroo_worked_example.json'), { locationId: 'l', timeZone: 'Europe/London', platformAccepts: { deliveroo: false } }).row;
  assert.equal(needsDeliveryDecision(rooInServos), true);
});

// ── 2. blocked sentences ─────────────────────────────────────────────────────

test('blockedSentence reads the server answer; the Stage 2 sentences come through word for word', () => {
  assert.equal(blockedSentence({ ok: false, blocked: '  Cancel the order on the Deliveroo tablet. ' }), 'Cancel the order on the Deliveroo tablet.');
  assert.equal(blockedSentence({ ok: true, sent: ['Acknowledged'] }), null);
  assert.equal(blockedSentence({ blocked: '' }), null);
  assert.equal(blockedSentence(null), null);
  const r = upStatusForAction('reject', { channel: 'deliveroo' });
  assert.equal(blockedSentence(r), 'Deliveroo does not take cancellations from the POS. Cancel the order on the Deliveroo tablet.');
  assert.doesNotMatch(r.blocked, /[\u2013\u2014]|\btill\b/i);
});

function fakeRouter(answer = { ok: true }) {
  const calls = []; const shown = [];
  const store = new Map();
  const r = createDeliveryAppPush({
    invoke: (fn, body) => { calls.push([fn, body]); return typeof answer === 'function' ? answer(fn, body) : Promise.resolve(answer); },
    hubrise: { pushStatus: () => Promise.resolve(), pushStock: () => Promise.resolve(), resyncStock: () => Promise.resolve(), pushCatalog: () => Promise.resolve(), isConnected: () => false, isAutoReceipt: () => true },
    storage: { get: (k) => (store.has(k) ? store.get(k) : null), set: (k, v) => store.set(k, v) },
    getLocation: () => 'loc-1',
    onBlocked: (sentence, order, action) => shown.push([sentence, order.ref, action]),
  });
  return { r, calls, shown, store };
}

test('router: a blocked answer reaches the screen (onBlocked) and still resolves to the caller', async () => {
  const blocked = { ok: false, blocked: 'Cancel the order on the Deliveroo tablet.' };
  const { r, shown } = fakeRouter(blocked);
  const res = await r.pushOrderStatus(UP({ customer: { channel: 'Deliveroo' } }), 'cancel', { reason: 'Voided: x' });
  assert.deepEqual(res, blocked);
  assert.deepEqual(shown, [['Cancel the order on the Deliveroo tablet.', 'UP-90001', 'cancel']]);
  const ok = fakeRouter({ ok: true, sent: ['Food Ready'] });
  await ok.r.pushOrderStatus(UP(), 'ready');
  assert.deepEqual(ok.shown, [], 'nothing to show when it went');
  // A handler that throws never breaks the push.
  const bad = createDeliveryAppPush({ invoke: () => Promise.resolve(blocked), hubrise: {}, storage: { get: () => null, set: () => {} }, onBlocked: () => { throw new Error('x'); } });
  assert.deepEqual(await bad.pushOrderStatus(UP(), 'cancel', { locationId: 'l' }), blocked);
});

// ── 3. prep minutes ──────────────────────────────────────────────────────────

test('Accept sends prep_minutes: the order estimate, else the venue default, plus the delay pill', async () => {
  assert.equal(acceptPrepMinutes(UP({ customer: { prepTime: { estimated: 18 } } }), null, 20), 18);
  assert.equal(acceptPrepMinutes(UP({ customer: { prepTime: { estimated: 18 } } }), 10, 20), 28);
  assert.equal(acceptPrepMinutes(UP(), 15, 20), 35);
  assert.equal(acceptPrepMinutes(UP(), null, null), null, 'nothing known: the server uses its saved default');
  assert.equal(acceptPrepMinutes(UP(), 10, '0'), null);

  const { r, calls, store } = fakeRouter();
  await r.pushOrderStatus(UP(), 'accept', { locationId: 'loc-1', delay_minutes: 10 });
  assert.deepEqual(calls.at(-1)[1], { ops_location_id: 'loc-1', ref: 'UP-90001', action: 'accept', delay_minutes: 10 }, 'no default cached yet');
  r.setUrbanpiperDefaultPrep('loc-1', 20);
  assert.equal(store.get(urbanpiperPrepKey('loc-1')), '20');
  assert.equal(r.getUrbanpiperDefaultPrep('loc-1'), 20);
  await r.pushOrderStatus(UP(), 'accept', { locationId: 'loc-1' });
  assert.equal(calls.at(-1)[1].prep_minutes, 20);
  await r.pushOrderStatus(UP(), 'accept', { locationId: 'loc-1', delay_minutes: 15 });
  assert.deepEqual(calls.at(-1)[1], { ops_location_id: 'loc-1', ref: 'UP-90001', action: 'accept', delay_minutes: 15, prep_minutes: 35 });
  await r.pushOrderStatus(UP(), 'ready', { locationId: 'loc-1' });
  assert.equal(calls.at(-1)[1].prep_minutes, undefined, 'only Accept carries a prep time');
  r.setUrbanpiperDefaultPrep('loc-1', null);
  assert.equal(r.getUrbanpiperDefaultPrep('loc-1'), null);
});

test('router: 86 changes go up as [{ id, available }] (the SERVER API shape)', () => {
  assert.deepEqual(upStockChanges([{ itemId: 'a', is86: true }, { itemId: 'b', is86: false }, { id: 'c', available: true }, null, {}]), [
    { id: 'a', available: false }, { id: 'b', available: true }, { id: 'c', available: true },
  ]);
});

// ── 4. pause orders ──────────────────────────────────────────────────────────

test('pause choices, bodies and words', () => {
  assert.deepEqual(PAUSE_CHOICES.map((c) => [c.label, c.minutes]), [['15 min', 15], ['30 min', 30], ['1 hour', 60], ['Until I turn it back on', null]]);
  assert.deepEqual(pauseBody(30), { action: 'pause', minutes: 30 });
  assert.deepEqual(pauseBody(null, ['Deliveroo', '']), { action: 'pause', platforms: ['deliveroo'] });
  assert.deepEqual(resumeBody(), { action: 'resume' });
  assert.deepEqual(resumeBody(['justeat']), { action: 'resume', platforms: ['justeat'] });
  const now = Date.parse('2026-12-17T14:00:00Z');
  const names = { deliveroo: 'Deliveroo', ubereats: 'Uber Eats', justeat: 'Just Eat' };
  const opts = { nowMs: now, nameOf: (c) => names[c], timeOf: () => '14:30' };
  assert.equal(pausedWords({ until: '2026-12-17T14:30:00Z', platforms: ['deliveroo', 'ubereats'] }, opts), 'Orders are paused on Deliveroo and Uber Eats until 14:30.');
  assert.equal(pausedWords({ until: null, platforms: [] }, opts), 'Orders are paused on every delivery app until you turn them back on.');
  assert.equal(pausedWords({ until: '2026-12-17T13:59:00Z', platforms: [] }, opts), null, 'a pause that ran out is gone');
  assert.equal(activePause(null, now), null);
  for (const c of PAUSE_CHOICES) assert.doesNotMatch(c.label, /[\u2013\u2014]/);
});

test('router: the pause seen by the Back Office card is kept for the POS, and runs out by itself', () => {
  const { r, store } = fakeRouter();
  const now = Date.now();
  r.setUrbanpiperPaused('loc-1', { until: new Date(now + 60_000).toISOString(), platforms: ['deliveroo'] });
  assert.ok(store.get(urbanpiperPausedKey('loc-1')));
  assert.deepEqual(r.getUrbanpiperPaused('loc-1', now).platforms, ['deliveroo']);
  assert.equal(r.getUrbanpiperPaused('loc-1', now + 120_000), null);
  r.setUrbanpiperPaused('loc-1', null);
  assert.equal(r.getUrbanpiperPaused('loc-1', now), null);
  store.set(urbanpiperPausedKey('loc-1'), '{not json');
  assert.equal(r.getUrbanpiperPaused('loc-1', now), null, 'a broken cache never throws');
});

// ── wiring (text pins: the screens and the store cannot run in node) ─────────

test('wiring: the popup, the Orders cards and realtime ask the one rule', () => {
  const app = read('src/App.jsx');
  assert.ok(app.includes("import { needsDeliveryDecision, platformAcceptedText } from './lib/urbanpiperPos.js';"));
  assert.ok(app.includes('const needsDecision = !isCancel && isDeliveryAppSource(alert.source) && needsDeliveryDecision(alertOrder);'));
  assert.ok(app.includes('platformAccepted: alert.platformAccepted === true || order?.customer?.platformAccepted === true,'));
  assert.ok(app.includes('<Icon name="check" size={18} />{acceptedText}'));

  const hub = read('src/surfaces/OrdersHub.jsx');
  assert.ok(hub.includes("const isHubriseNew = isDeliveryAppSource(order.source) && order.status === 'received' && needsDeliveryDecision(order);"));
  assert.ok(hub.includes('const acceptedOnTablet = platformAcceptedText(order);'));
  assert.ok(hub.includes('{acceptedOnTablet && <div data-platform-accepted'));
  assert.ok(hub.includes('<DeliveryPauseControl />'));
  // Accept keeps its delay pills.
  assert.ok(hub.includes('{delayOpen && [10, 15, 20, 30].map(m => ('));

  const rt = read('src/lib/realtime.js');
  assert.ok(rt.includes('platformAccepted: isPlatformAccepted(row),'));
  assert.ok(rt.includes("const hubriseAuto = isDeliveryAppSource(src) && (row.status === 'prep' || isPlatformAccepted(row));"), 'straight to the kitchen');
});

test('wiring: a blocked sentence is a toast, and a blocked reject keeps the order', () => {
  const store = read('src/store/index.js');
  assert.ok(store.includes("setDeliveryAppBlockedHandler((sentence) => {\n  useStore.getState().showToast?.(sentence, 'error', 9000);\n});"));
  assert.ok(store.includes("if (deliveryProvider(o) === 'urbanpiper') {\n        Promise.resolve(push).then((r) => { if (!blockedSentence(r)) drop(); }, drop);\n        return;"));
  assert.ok(store.includes("pushOrderStatus(o, 'accept', { locationId: locId, ...(delayMinutes ? { delay_minutes: delayMinutes } : {}) }).catch(() => {});"), 'the delay pills still ride as delay_minutes');
  const push = read('src/lib/deliveryAppPush.js');
  assert.ok(push.includes('onBlocked: (sentence, order, action) => { blockedHandler?.(sentence, order, action); },'));
});

test('wiring: the Orders pause control is UrbanPiper only, never on a training POS, and calls the store toggle', () => {
  const c = read('src/components/DeliveryPauseControl.jsx');
  assert.ok(c.includes('if (!locId || isTrainingMode() || !isUrbanpiperConnected(locId)) return null;'));
  assert.ok(c.includes('await urbanpiperPause(locId, { minutes: choice.minutes });'));
  assert.ok(c.includes('await urbanpiperResume(locId);'));
  const words = c.match(/'[^'\n]*'|`[^`\n]*`|>[^<>{}\n]+</g).join(' ');
  assert.doesNotMatch(words, /[\u2013\u2014]|\btill\b|\btick\b/i);
});
