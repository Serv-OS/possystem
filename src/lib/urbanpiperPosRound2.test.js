// node --test: Round 2 (review fixes, 17 Dec) for the POS side of UrbanPiper (POS fixer B1).
// Fault 2 (an order accepted later on the platform reaches the kitchen), booking on arrival and on
// the platform's Completed, the Delivered step, the reason picker, the order card and docket lines,
// the accept countdown, scheduled orders, the training POS, the device_status alerts banner.
// Pure rules are called; screens, the store and realtime (node cannot load them) are read as text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  isUrbanpiperOrder, cancelReasons, isSelfDelivery, collectedAction, deliveryInfoLines, deliveryKitchenNote,
  acceptCountdown, scheduledFireAt, SCHEDULED_PREP_FALLBACK, bookOnArrival, routeOnServerAccept, bookOnServerCollected,
  isReplacedCancel, alertsToShow, alertKey, ALERT_SNOOZE_MS, finalFailureSentence,
} from './urbanpiperPos.js';
import { createDeliveryAppPush, urbanpiperAlertsKey } from './deliveryAppRouter.js';
import { UP_CANCEL_REASONS } from '../../supabase/functions/_shared/urbanpiper-map.ts';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const BAD_WORDS = /[–—]|\btill\b|\btick\b/i;
const screenWords = (src) => (src.match(/'[^'\n]*'|`[^`\n]*`|>[^<>{}\n]+</g) || []).join(' ');

const UP = (customer = {}, extra = {}) => ({
  ref: 'UP-900123', source: 'delivery_app', type: 'delivery', status: 'received',
  customer: { provider: 'urbanpiper', channel: 'Deliveroo', paid: true, ...customer }, ...extra,
});
const HR = { ref: 'HR-1', source: 'hubrise', status: 'received', customer: { channel: 'Deliveroo', paid: true, platformAccepted: true } };

// ── who is an UrbanPiper order ───────────────────────────────────────────────

test('only UrbanPiper orders take the round 2 rules; HubRise behaves exactly as before', () => {
  assert.equal(isUrbanpiperOrder(UP()), true);
  assert.equal(isUrbanpiperOrder(HR), false);
  assert.equal(isUrbanpiperOrder({ source: 'online', customer: { provider: 'urbanpiper' } }), false);
  assert.deepEqual(deliveryInfoLines(HR), []);
  assert.equal(bookOnArrival(HR), false);
  assert.equal(collectedAction(HR), 'collected');
});

// ── reasons ──────────────────────────────────────────────────────────────────

test('Reject asks why from the server list UP_CANCEL_REASONS, in plain words', () => {
  const list = cancelReasons();
  assert.equal(list, UP_CANCEL_REASONS, 'the server list itself, never a copy');
  assert.ok(list.length > 3 && list.every((r) => r.code && r.label));
  assert.ok(list.some((r) => r.code === 'unspecified'));
  for (const r of list) assert.doesNotMatch(r.label, BAD_WORDS);
});

// ── delivered ────────────────────────────────────────────────────────────────

test('our own driver: the last step is Delivered and sends delivered; a platform rider sends collected', () => {
  assert.equal(isSelfDelivery(UP({ deliveryType: 'self' })), true);
  assert.equal(collectedAction(UP({ deliveryType: 'self' })), 'delivered');
  assert.equal(collectedAction(UP({ deliveryType: 'platform' })), 'collected');
  assert.equal(collectedAction(UP({ deliveryType: 'pickup' })), 'collected');
  assert.equal(collectedAction(UP()), 'collected');
});

// ── the card and docket lines ────────────────────────────────────────────────

test('card lines: replaced by, replaces, scheduled, who delivers, rider, access code, cutlery, platform state', () => {
  const o = UP({
    replaces: 'UP-900100', scheduledFor: '2026-12-17T18:30:00Z', deliveryType: 'platform',
    rider: { state: 'at-store', name: 'Rider One', phone: '07700 900000', at: 'x' }, accessCode: '482 113',
    cutlery: false, upState: 'Acknowledged',
  });
  const lines = deliveryInfoLines(o, { timeOf: () => '18:30' });
  assert.deepEqual(lines.map((l) => [l.key, l.text]), [
    ['replaces', 'Replaces order 900100'],
    ['scheduled', 'For 18:30'],
    ['deliveryType', 'Deliveroo rider picks it up'],
    ['rider', 'Rider: Rider One, 07700 900000, here'],
    ['accessCode', 'Access code 482 113'],
    ['cutlery', 'No cutlery'],
    ['upState', 'Deliveroo: accepted'],
  ]);
  assert.deepEqual(deliveryInfoLines(UP({ deliveryType: 'self', cutlery: true })).map((l) => l.text), ['Our own driver delivers', 'Cutlery wanted']);
  assert.deepEqual(deliveryInfoLines(UP({ deliveryType: 'pickup' })).map((l) => l.text), ['Customer picks it up']);
  assert.deepEqual(deliveryInfoLines(UP({ rider: { state: 'out_for_delivery' } })).map((l) => l.text), ['Rider: on the way to the customer']);
  assert.deepEqual(deliveryInfoLines(UP({ rider: { state: 'some_new_state', name: 'A' } })).map((l) => l.text), ['Rider: A, some new state']);
  assert.deepEqual(deliveryInfoLines(UP({ phoneAccessCode: '1234' })).map((l) => l.text), ['Access code 1234'], 'the Stage 2 name too');
  // The edited order's old card: "Replaced by order X" in grey, and no platform state under it.
  const old = deliveryInfoLines(UP({ replacedBy: 'UP-900130', upState: 'Cancelled' }));
  assert.deepEqual(old.map((l) => [l.text, l.tone]), [['Replaced by order 900130', 'quiet']]);
  for (const l of lines) assert.doesNotMatch(l.text, BAD_WORDS);
});

test('the docket and kitchen screen: the same lines as one note, without the platform state or replaced by', () => {
  const o = UP({ replaces: 'UP-900100', deliveryType: 'self', cutlery: true, upState: 'Acknowledged', accessCode: '55' });
  assert.equal(deliveryKitchenNote(o), 'Replaces order 900100\nOur own driver delivers\nAccess code 55\nCutlery wanted');
  assert.equal(deliveryKitchenNote(UP()), null);
  assert.equal(deliveryKitchenNote(HR), null);
  assert.equal(deliveryKitchenNote(UP({ replacedBy: 'UP-9' })), null);
});

// ── countdown ────────────────────────────────────────────────────────────────

test('accept countdown is a guide: "about N min", amber under 2 minutes, then accept now', () => {
  const now = Date.parse('2026-12-17T12:00:00Z');
  assert.deepEqual(acceptCountdown('2026-12-17T12:07:32Z', now), { left: 452, text: 'Accept within about 8 min', tone: 'info' });
  assert.deepEqual(acceptCountdown('2026-12-17T12:01:05Z', now), { left: 65, text: 'Accept within about 2 min', tone: 'warn' });
  assert.deepEqual(acceptCountdown('2026-12-17T12:00:20Z', now), { left: 20, text: 'Accept within about 1 min', tone: 'warn' });
  assert.deepEqual(acceptCountdown('2026-12-17T11:59:00Z', now), { left: 0, text: 'Accept now: the delivery app may cancel it', tone: 'bad' });
  assert.equal(acceptCountdown(null, now), null);
  assert.equal(acceptCountdown('nonsense', now), null);
});

test('a status UrbanPiper refused for good (final: true) is shown to staff once; a retried failure stays quiet', async () => {
  assert.equal(finalFailureSentence({ ok: false, final: true, error: 'Deliveroo did not take the change, and ServOS will not send it again.' }), 'Deliveroo did not take the change, and ServOS will not send it again.');
  assert.equal(finalFailureSentence({ ok: false, error: 'UrbanPiper did not take the change. ServOS will send it again. (x)' }), null);
  assert.equal(finalFailureSentence({ final: true }), 'The delivery app refused the change. Check the order on its tablet.');
  const shown = [];
  const mk = (impl) => createDeliveryAppPush({ invoke: impl, hubrise: {}, storage: { get: () => null, set: () => {} }, onBlocked: (s) => shown.push(s) });
  // on a 502 (the error carries final)
  const r502 = mk(() => Promise.reject(Object.assign(new Error('Just Eat refused it for good.'), { final: true })));
  await assert.rejects(r502.pushOrderStatus(UP(), 'ready', { locationId: 'l' }));
  await assert.rejects(r502.pushOrderStatus(UP(), 'ready', { locationId: 'l' }));
  assert.deepEqual(shown, ['Just Eat refused it for good.'], 'once');
  // a failure that will be retried says nothing
  const retried = mk(() => Promise.reject(new Error('UrbanPiper did not take the change. ServOS will send it again. (x)')));
  await assert.rejects(retried.pushOrderStatus(UP(), 'ready', { locationId: 'l' }));
  assert.equal(shown.length, 1);
  // in a 200 answer
  const r200 = mk(() => Promise.resolve({ ok: false, final: true, error: 'Refused for good.' }));
  await r200.pushOrderStatus(UP(), 'ready', { locationId: 'l' });
  assert.deepEqual(shown, ['Just Eat refused it for good.', 'Refused for good.']);
  assert.ok(read('src/lib/deliveryAppPush.js').includes("throw Object.assign(new Error(msg || 'request failed'), { final });"));
});

test('modifiedFrom reads as replaces; the connected flag change tells the screens (rpos-urbanpiper-status)', () => {
  assert.deepEqual(deliveryInfoLines(UP({ modifiedFrom: 'UP-900100' })).map((l) => l.text), ['Replaces order 900100']);
  const changes = []; const store = new Map();
  const r = createDeliveryAppPush({ invoke: () => Promise.resolve({}), hubrise: {}, storage: { get: (k) => (store.has(k) ? store.get(k) : null), set: (k, v) => store.set(k, v) }, onConnectedChange: (loc, on) => changes.push([loc, on]) });
  r.setUrbanpiperConnected('loc-1', true);
  r.setUrbanpiperConnected('loc-1', true);
  r.setUrbanpiperConnected('loc-1', false);
  assert.deepEqual(changes, [['loc-1', true], ['loc-1', false]], 'only on a change');
  const push = read('src/lib/deliveryAppPush.js');
  assert.ok(push.includes("export const URBANPIPER_STATUS_EVENT = 'rpos-urbanpiper-status';"));
  assert.ok(push.includes('onConnectedChange: () => { try { window.dispatchEvent(new Event(URBANPIPER_STATUS_EVENT)); } catch { /* no window */ } },'));
});

test('demo reports: the mock closed checks carry the demo delivery app sales for the venue country', () => {
  const st = read('src/store/index.js');
  assert.ok(st.includes("import { demoDeliveryAppSales } from '../../supabase/functions/_shared/demoHistory.js';"));
  const mock = st.slice(st.indexOf('closedChecks: isMock ? ['), st.indexOf('] : [],', st.indexOf('closedChecks: isMock ? [')));
  assert.ok(mock.includes('...demoDeliveryAppSales({ country: activeCountry(), now: Date.now() }),'));
});

// ── scheduled orders ─────────────────────────────────────────────────────────

test('a scheduled order goes to the kitchen at its time minus prep minutes', () => {
  const at = Date.parse('2026-12-17T18:30:00Z');
  assert.equal(scheduledFireAt(UP({ scheduledFor: '2026-12-17T18:30:00Z', prepTime: { estimated: 25 } }), 15), at - 25 * 60_000);
  assert.equal(scheduledFireAt(UP({ scheduledFor: '2026-12-17T18:30:00Z' }), 15), at - 15 * 60_000);
  assert.equal(scheduledFireAt(UP({ scheduledFor: '2026-12-17T18:30:00Z' }), null), at - SCHEDULED_PREP_FALLBACK * 60_000);
  assert.equal(scheduledFireAt(UP(), 15), null);
});

// ── realtime rules (master POS) ──────────────────────────────────────────────

test('book on arrival: a paid UrbanPiper order accepted on the tablet or auto accepted', () => {
  assert.equal(bookOnArrival({ ...UP({ platformAccepted: true }), status: 'prep' }), true);
  assert.equal(bookOnArrival({ ...UP({ autoAccepted: true }), status: 'prep' }), true);
  assert.equal(bookOnArrival(UP()), false, 'waits for a ServOS accept (which books)');
  assert.equal(bookOnArrival(UP({ platformAccepted: true, paid: false })), false, 'unpaid books when the balance is taken');
  assert.equal(bookOnArrival(UP({ platformAccepted: true, replacedBy: 'UP-2' })), false);
});

test('fault 2: a row the server moves from new to prep, not routed, is routed (UrbanPiper only)', () => {
  const up = (o, n) => ({ eventType: 'UPDATE', old: o, new: n });
  const row = { ...UP({ platformAccepted: true }), status: 'prep', kitchen_routed_at: null };
  assert.equal(routeOnServerAccept(up({ status: 'received' }, row)), true);
  assert.equal(routeOnServerAccept(up({ status: 'received' }, { ...row, kitchen_routed_at: '2026-12-17T12:00:00Z' })), false, 'already routed');
  assert.equal(routeOnServerAccept(up({ status: 'prep' }, row)), false, 'not a move');
  assert.equal(routeOnServerAccept(up({ status: 'ready' }, row)), false, 'backwards is never a route');
  assert.equal(routeOnServerAccept(up({ status: 'received' }, { ...HR, status: 'prep', kitchen_routed_at: null })), false, 'HubRise exactly as before');
  assert.equal(routeOnServerAccept({ eventType: 'INSERT', new: row }), false);
});

test('platform Completed: a paid row the server moves to collected books if not booked; an edit is not a cancel', () => {
  const p = (o, n) => ({ eventType: 'UPDATE', old: o, new: n });
  assert.equal(bookOnServerCollected(p({ status: 'prep' }, { ...UP(), status: 'collected' })), true);
  assert.equal(bookOnServerCollected(p({ status: 'collected' }, { ...UP(), status: 'collected' })), false);
  assert.equal(bookOnServerCollected(p({ status: 'prep' }, { ...UP({ paid: false }), status: 'collected' })), false);
  assert.equal(bookOnServerCollected(p({ status: 'prep' }, { ...HR, status: 'collected' })), false);
  assert.equal(isReplacedCancel(p({ status: 'prep' }, { ...UP({ replacedBy: 'UP-2' }), status: 'cancelled' })), true);
  assert.equal(isReplacedCancel(p({ status: 'prep' }, { ...UP(), status: 'cancelled' })), false, 'a real cancel keeps its red alert');
});

// ── training POS, alerts ─────────────────────────────────────────────────────

function router({ training = false, answer = { ok: true } } = {}) {
  const calls = []; const store = new Map(); const seen = [];
  const hub = { pushStatus: (...a) => { calls.push(['hubrise', ...a]); return Promise.resolve(); }, pushStock: (...a) => { calls.push(['hubrise.stock', ...a]); return Promise.resolve(); }, resyncStock: () => Promise.resolve(), pushCatalog: () => Promise.resolve(), isConnected: () => true, isAutoReceipt: () => true };
  const r = createDeliveryAppPush({
    invoke: (fn, body) => { calls.push([fn, body]); return Promise.resolve(answer); },
    hubrise: hub, storage: { get: (k) => (store.has(k) ? store.get(k) : null), set: (k, v) => store.set(k, v) },
    getLocation: () => 'loc-1', isTraining: () => training, onDeviceStatus: (loc, a) => seen.push([loc, a.connected]),
  });
  return { r, calls, store, seen };
}

test('a training POS pushes nothing to any platform: accept, reject, void, 86, resync, menu (HubRise too)', async () => {
  const { r, calls } = router({ training: true });
  r.setUrbanpiperConnected('loc-1', true);
  assert.equal(await r.pushOrderStatus(UP(), 'accept', { locationId: 'loc-1' }), null);
  assert.equal(await r.pushOrderStatus(UP(), 'reject', { locationId: 'loc-1' }), null);
  assert.equal(await r.pushOrderStatus(UP(), 'cancel', { locationId: 'loc-1', reason: 'Voided: x' }), null);
  assert.equal(await r.pushOrderStatus(HR, 'accept', { locationId: 'loc-1' }), null);
  assert.deepEqual(await r.pushStock('loc-1', [{ itemId: 'a', is86: true }]), []);
  assert.deepEqual(await r.resyncStock('loc-1'), []);
  assert.deepEqual(await r.pushMenu('loc-1'), []);
  assert.deepEqual(calls, []);
  // A live POS still pushes.
  const live = router();
  live.r.setUrbanpiperConnected('loc-1', true);
  await live.r.pushOrderStatus(UP(), 'accept', { locationId: 'loc-1' });
  await live.r.pushStock('loc-1', [{ itemId: 'a', is86: true }]);
  assert.deepEqual(live.calls.map((c) => c[0]), ['urbanpiper-order-status', 'hubrise.stock', 'urbanpiper-stock-push']);
});

test('device_status alerts are kept for the banner; the banner is told; dismissed ones come back after 30 minutes', async () => {
  const alerts = [{ kind: 'platform_off', message: 'Uber Eats has switched your store off.', at: 't' }, { kind: 'order_failed', message: 'Order 4821 did not reach Deliveroo.', at: 't' }];
  const { r, store, seen } = router({ answer: { ok: true, connected: true, auto_print_receipt: true, default_prep_minutes: 20, paused: null, alerts } });
  await r.refreshDeviceStatus('loc-1');
  assert.deepEqual(r.getUrbanpiperAlerts('loc-1'), alerts);
  assert.deepEqual(seen, [['loc-1', true]]);
  r.applyDeviceStatus('loc-1', { connected: false });
  assert.deepEqual(r.getUrbanpiperAlerts('loc-1'), [], 'not connected: nothing to show');
  store.set(urbanpiperAlertsKey('loc-1'), '{bad');
  assert.deepEqual(r.getUrbanpiperAlerts('loc-1'), []);

  const now = Date.parse('2026-12-17T12:00:00Z');
  assert.deepEqual(alertsToShow(alerts, {}, now), alerts);
  const dismissed = { [alertKey(alerts[0])]: now - 5 * 60_000 };
  assert.deepEqual(alertsToShow(alerts, dismissed, now), [alerts[1]]);
  assert.deepEqual(alertsToShow(alerts, dismissed, now + ALERT_SNOOZE_MS), alerts, 'still there after 30 minutes: back');
  assert.deepEqual(alertsToShow([{ kind: 'x', message: '  ' }, null], {}, now), []);
});

// ── wiring (text pins) ───────────────────────────────────────────────────────

test('realtime: fault 2 route, book on arrival and on platform Completed, all master only; an edit is quiet', () => {
  const rt = read('src/lib/realtime.js');
  for (const s of [
    "if (payload.eventType === 'UPDATE' && routeOnServerAccept(payload) && isMasterTillHere(locationId)) {\n        offerLiveOrder(queueRowToRouteOrder(payload.new));",
    'if (bookOnArrival(row) && isMasterTillHere(locationId)) store.getState().bookChannelSale?.(queueFromRow(row));',
    'if (bookOnServerCollected(payload) && isMasterTillHere(locationId)) {\n        store.getState().bookChannelSale?.(queueFromRow(payload.new));',
    'const replaced = isReplacedCancel(payload);',
    'if (!replaced) {\n        const cancelAlert = channelCancelAlert(payload);',
  ]) assert.ok(rt.includes(s), s);
  // The HubRise INSERT route is untouched.
  assert.ok(rt.includes("if (isMaster && !row.kitchen_routed_at && (!isDeliveryAppSource(src) || hubriseAuto)) {"));
});

test('store: scheduled orders wait, reasons ride with Reject, Delivered for our own driver, docket and screen lines', () => {
  const st = read('src/store/index.js');
  for (const s of [
    'const fireAt = scheduledFireAt(order, getUrbanpiperDefaultPrep(getActiveLocationSync()));',
    'if (fireAt != null && fireAt > (Number(order.sentAt) || 0)) order = { ...order, sentAt: fireAt };',
    "rejectOrderByRef: (ref, reasonCode = null) => {",
    "...(reasonCode ? { reason_code: reasonCode } : {}) });",
    'pushOrderStatus(o, collectedAction(o), { locationId: record.locationId }).catch(() => {});',
    'if (_upKitchenNote) _kdsMeta.note = joinNotes(_upKitchenNote, _kdsMeta.note);',
    "appLines: deliveryInfoLines(order, { forKitchen: true,",
  ]) assert.ok(st.includes(s), s);
  // The deferral sits before the existing pre order rule (the timer that claims nothing).
  assert.ok(st.indexOf('const fireAt = scheduledFireAt(order') < st.indexOf('const sentAtMs = order.sentAt || Date.now();'));
  assert.ok(read('src/lib/printDoc.js').includes("(Array.isArray(delivery.appLines) ? delivery.appLines : []).forEach((l) => { if (l) b.bold(true).line(String(l)).bold(false); });"));
  // Training: one guard in the push wiring covers accept, reject, void, 86 and menu.
  assert.ok(read('src/lib/deliveryAppPush.js').includes('isTraining: isTrainingMode,'));
});

test('screens: reason picker, Delivered step, card lines, countdown, alerts banner', () => {
  const hub = read('src/surfaces/OrdersHub.jsx');
  for (const s of [
    'if (isUrbanpiperOrder(o)) { setReasonOrder(o); return; }',
    "onPick={(code) => { const o = reasonOrder; setReasonOrder(null); rejectOrderByRef(o.ref, code); }}",
    "next === 'collected' ? collectedAction(o) : null;",
    "const deliveredStep = !chargeStep && order.status === 'ready' && isSelfDelivery(order);",
    "deliveredStep ? 'Delivered →'",
    '{upLines.map(l => <div key={l.key} data-up-line={l.key}',
    '{isHubriseNew && order.customer?.acceptBy && <div style={{ marginTop:4 }}><AcceptCountdown acceptBy={order.customer.acceptBy} /></div>}',
  ]) assert.ok(hub.includes(s), s);
  const app = read('src/App.jsx');
  for (const s of [
    '<DeliveryAlertsBanner />',
    'if (order && isUrbanpiperOrder(order)) { setAskReason(true); return; }',
    '{askReason && <DeliveryReasonPicker who={alert.who} orderRef={alert.ref} onPick={rejectWith} onClose={() => setAskReason(false)} />}',
    '<AcceptCountdown acceptBy={order.customer.acceptBy} size={17} />',
  ]) assert.ok(app.includes(s), s);
  for (const f of ['src/components/AcceptCountdown.jsx', 'src/components/DeliveryReasonPicker.jsx', 'src/components/DeliveryAlertsBanner.jsx']) {
    assert.doesNotMatch(screenWords(read(f)), BAD_WORDS, f);
  }
  const banner = read('src/components/DeliveryAlertsBanner.jsx');
  assert.ok(banner.includes('window.addEventListener(URBANPIPER_STATUS_EVENT, bump);'));
  assert.ok(banner.includes('const list = alertsToShow(getUrbanpiperAlerts(locId), readDismissed(), Date.now());'));
});
