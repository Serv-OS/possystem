// node --test: Round 3 (Review 3 and the guide writer's findings) for the POS side of UrbanPiper.
// Pure rules are called; the store, realtime and the screens (node cannot load them) are read as text.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  bookOnArrival, routeOnArrival, isReplacedCancel, isEdited, deliveryInfoLines, receiptAtKitchenTime,
  bookOnCatchUp, CATCH_UP_BOOK_HOURS, cancelReasons, TRAINING_DELIVERY_WORDS, DEFAULT_PREP_MINUTES,
  SCHEDULED_PREP_FALLBACK, CHANGED_ON_APP_WORDS,
} from './urbanpiperPos.js';
import { UP_CANCEL_REASONS } from '../../supabase/functions/_shared/urbanpiper-map.ts';
import { upOrderToQueueRow } from '../../supabase/functions/_shared/urbanpiper-map.ts';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const BAD_WORDS = /[–—]|\btill\b|\btick\b|\bchannel\b|\breconcile\b/i;
const UP = (customer = {}, extra = {}) => ({
  ref: 'UP-900123', source: 'delivery_app', type: 'delivery', status: 'prep',
  customer: { provider: 'urbanpiper', channel: 'Deliveroo', paid: true, ...customer }, ...extra,
});
const HR = (extra = {}) => ({ ref: 'HR-1', source: 'hubrise', status: 'prep', customer: { channel: 'Deliveroo', paid: true }, ...extra });

// ── Review 3, item 1: never book a cancelled row ────────────────────────────

test('R3-1: bookOnArrival books only at prep, ready or collected; a replayed cancelled order never books', () => {
  for (const st of ['prep', 'ready', 'collected']) assert.equal(bookOnArrival(UP({ platformAccepted: true }, { status: st })), true, st);
  for (const st of ['cancelled', 'received', null, 'scheduled']) assert.equal(bookOnArrival(UP({ platformAccepted: true }, { status: st })), false, String(st));
  assert.equal(bookOnArrival(UP({ platformAccepted: true, modified: true })), false, 'an edit never books');
});

// ── Review 3, item 2: the arrival route ─────────────────────────────────────

test('R3-2: on arrival a delivery app row routes at prep, or accepted on the tablet while still new; never ready, collected or cancelled', () => {
  assert.equal(routeOnArrival(UP()), true);
  assert.equal(routeOnArrival(UP({ platformAccepted: true }, { status: 'received' })), true);
  for (const st of ['ready', 'collected', 'cancelled']) assert.equal(routeOnArrival(UP({ platformAccepted: true }, { status: st })), false, st);
  assert.equal(routeOnArrival(UP({}, { status: 'received' })), false, 'waits for Accept');
  // HubRise exactly as before: prep routes, received waits.
  assert.equal(routeOnArrival(HR()), true);
  assert.equal(routeOnArrival(HR({ status: 'received' })), false);
  assert.equal(routeOnArrival({ source: 'online', status: 'prep' }), false, 'not a delivery app row (the caller routes those itself)');
  const rt = read('src/lib/realtime.js');
  assert.ok(rt.includes('const hubriseAuto = routeOnArrival(row);'));
  assert.ok(rt.includes('if (hubriseAuto && isDeliveryAutoReceipt(row, locationId) && !receiptAtKitchenTime(row)) {'), 'no receipt for a row that does not route');
});

// ── Review 3, item 3: training POS ──────────────────────────────────────────

test('R3-3: on a training POS, Reject and Void of a delivery app order change nothing and say why (HubRise too)', () => {
  assert.equal(TRAINING_DELIVERY_WORDS, 'Training mode: use a live POS for real delivery orders.');
  const st = read('src/store/index.js');
  const reject = st.slice(st.indexOf('rejectOrderByRef: (ref, reasonCode = null) => {'), st.indexOf('const drop = () =>', st.indexOf('rejectOrderByRef: (ref, reasonCode = null) => {')));
  assert.ok(reject.includes("if (isDeliveryAppSource(o.source) && isTrainingMode()) { get().showToast?.(TRAINING_DELIVERY_WORDS, 'info', 5000); return; }"));
  const voidFn = st.slice(st.indexOf('voidQueueOrder: (ref, { manager, reason, _upAsked = false }) => {'), st.indexOf('const lines = voidableLines(o.items);'));
  assert.ok(voidFn.includes("if (isDeliveryAppSource(o.source) && isTrainingMode()) { get().showToast?.(TRAINING_DELIVERY_WORDS, 'info', 5000); return null; }"));
});

// ── Review 3, item 7: the catch up book ─────────────────────────────────────

test('R3-7: the master catch up books paid UrbanPiper rows at prep, ready or collected from the last 24 hours, once', () => {
  const now = Date.parse('2026-12-17T20:00:00Z');
  const at = (h) => new Date(now - h * 3_600_000).toISOString();
  assert.equal(CATCH_UP_BOOK_HOURS, 24);
  assert.equal(bookOnCatchUp({ ...UP(), created_at: at(2) }, now), true);
  assert.equal(bookOnCatchUp({ ...UP({}, { status: 'collected' }), created_at: at(23) }, now), true);
  assert.equal(bookOnCatchUp({ ...UP(), created_at: at(25) }, now), false, 'older than 24 hours');
  assert.equal(bookOnCatchUp({ ...UP({ paid: false }), created_at: at(1) }, now), false);
  assert.equal(bookOnCatchUp({ ...UP({}, { status: 'cancelled' }), created_at: at(1) }, now), false);
  assert.equal(bookOnCatchUp({ ...UP({ replacedBy: 'UP-2' }), created_at: at(1) }, now), false);
  assert.equal(bookOnCatchUp({ ...HR(), created_at: at(1) }, now), false, 'HubRise exactly as before');
  const rt = read('src/lib/realtime.js');
  const fn = rt.slice(rt.indexOf('export async function bookMissedDeliverySales('));
  for (const s of [
    "if (!supabase || !locationId || !master(locationId)) return 0;",
    ".eq('location_id', locationId).eq('source', 'delivery_app').in('status', [...BOOKABLE_STATUSES]).gte('created_at', since)",
    "const { data: booked } = await supabase.from('closed_checks').select('id').in('id', ids);",
    'if (have.has(channelCheckId(r))) continue;',
    'await store.getState().bookChannelSale?.(queueFromRow(r));',
  ]) assert.ok(fn.includes(s), s);
  assert.ok(rt.includes('setInterval(() => { bookMissedDeliverySales(store, locationId); }, CATCH_UP_BOOK_GAP_MS),'));
  assert.ok(rt.includes('_upBookTimers.forEach((t) => { clearTimeout(t); clearInterval(t); }); _upBookTimers = [];'), 'stops with realtime');
});

// ── Review 3, item 8 and the extras ─────────────────────────────────────────

test('R3-8: the new order popup is keyed by its alert, so a reason picker never rejects the wrong order', () => {
  assert.ok(read('src/App.jsx').includes('<OrderAlert key={orderAlert.key} alert={orderAlert} onDismiss={dismissOrderAlert} setSurface={setSurface} />'));
});

test('an edit with no new order yet (is_modified, no modified_to) is quiet and grey: "This order was changed on the app"', () => {
  const p = (n) => ({ eventType: 'UPDATE', old: { status: 'prep' }, new: n });
  assert.equal(isEdited(UP({ modified: true })), true);
  assert.equal(isReplacedCancel(p(UP({ modified: true }, { status: 'cancelled' }))), true);
  assert.equal(isReplacedCancel(p(UP({}, { status: 'cancelled' }))), false, 'a real cancel keeps its red alert');
  assert.deepEqual(deliveryInfoLines(UP({ modified: true, upState: 'Cancelled' }, { status: 'cancelled' })).map((l) => [l.text, l.tone]), [[CHANGED_ON_APP_WORDS, 'quiet']]);
  assert.equal(CHANGED_ON_APP_WORDS, 'This order was changed on the app');
  const rt = read('src/lib/realtime.js');
  assert.ok(rt.includes('if (!replaced) {\n        const cancelAlert = channelCancelAlert(payload);'));
});

test('a scheduled order: no dispatch receipt on arrival or on Accept; it prints once, when it goes to the kitchen', () => {
  assert.equal(receiptAtKitchenTime(UP({ scheduledFor: '2026-12-17T19:00:00Z' })), true);
  assert.equal(receiptAtKitchenTime(UP()), false);
  assert.equal(receiptAtKitchenTime(HR()), false);
  const st = read('src/store/index.js');
  assert.ok(st.includes('if (isDeliveryAutoReceipt(o, locId) && !receiptAtKitchenTime(o)) get().printDeliveryAppReceipt?.(o, { manual: true });'));
  const route = st.slice(st.indexOf('routeKioskOrderPrints: async (order, opts = {}) => {'));
  const claim = route.indexOf('const claimedRow = r.data?.[0] || null;');
  const print = route.indexOf("if (!opts?.force && receiptAtKitchenTime(order) && isDeliveryAutoReceipt(order, locId)) {");
  assert.ok(claim > 0 && print > claim, 'after the claim, so once across every device');
});

// ── the guide writer's findings ─────────────────────────────────────────────

test('guide 1, 5: the words staff see: Send menu, no dashes, never channel or reconcile', () => {
  const st = read('src/store/index.js');
  assert.ok(st.includes("Send the menu again from the Back Office.`, 'warning');"));
  assert.ok(!st.includes('Push the menu to the delivery apps again.'));
  assert.ok(st.includes('`Accepted, kitchen running ${delayMinutes} min late. The delivery app has been told.`'));
  assert.ok(st.includes('`Delivery app order ${o.ref} was not booked to sales: ${error.message}`'));
  assert.ok(!st.includes('(channel notified)'));
  const app = read('src/App.jsx');
  for (const s of ['Kitchen running behind: accept for', "on {alert.who || 'the app'}. If the kitchen has started it, stop and check it.", 'The delivery app will be told.']) assert.ok(app.includes(s), s);
  assert.ok(!app.includes('stop and reconcile'));
  assert.ok(read('src/surfaces/OrdersHub.jsx').includes('The delivery app will be told.`'));
  for (const w of [TRAINING_DELIVERY_WORDS, CHANGED_ON_APP_WORDS]) assert.doesNotMatch(w, BAD_WORDS);
});

test('guide 2: rider states in UrbanPiper words, with spaces, and Unassigned / Reassigned in plain words', () => {
  const r = (state) => deliveryInfoLines(UP({ rider: { state, name: 'R' } })).find((l) => l.key === 'rider').text;
  assert.equal(r('At store'), 'Rider: R, here');
  assert.equal(r('at-store'), 'Rider: R, here');
  assert.equal(r('Out for delivery'), 'Rider: R, on the way to the customer');
  assert.equal(r('Unassigned'), 'Rider: R, no rider yet');
  assert.equal(r('Reassigned'), 'Rider: R, a new rider is on the way to us');
  assert.equal(r('Assigned'), 'Rider: R, on the way to us');
  assert.equal(r('Delivered'), 'Rider: R, delivered');
});

test('guide 3: one prep default (15 minutes) on the POS, the card and the demo', () => {
  assert.equal(DEFAULT_PREP_MINUTES, 15);
  assert.equal(SCHEDULED_PREP_FALLBACK, 15);
  assert.ok(read('src/backoffice/sections/UrbanPiperCard.jsx').includes('useState(String(status.policy?.default_prep_minutes ?? DEFAULT_PREP_MINUTES))'));
  assert.ok(read('src/lib/urbanpiperMock.js').includes('default_prep_minutes: 15,'));
});

test('guide 7: the reasons are the server list only', () => {
  assert.equal(cancelReasons(), UP_CANCEL_REASONS);
  assert.ok(!read('src/lib/urbanpiperPos.js').includes('FALLBACK_CANCEL_REASONS'));
});

test('guide 8: the worked example card is the real mapped row: two Flat White lines (one with Oat milk) and a Bacon roll, 11.50', () => {
  const row = upOrderToQueueRow(JSON.parse(readFileSync(new URL('./urbanpiper/fixtures/hand_deliveroo_worked_example.json', import.meta.url), 'utf8')), { locationId: 'l', timeZone: 'Europe/London', phoneRegion: 'GB' }).row;
  assert.equal(row.total, 11.5);
  assert.deepEqual(row.items.map((i) => [i.name, i.qty, i.price, (i.mods || []).map((m) => [m.name || m.label, m.price])]), [
    ['Flat White', 1, 3.3, []], ['Flat White', 1, 3.3, [['Oat milk', 0.4]]], ['Bacon roll', 1, 4.5, []],
  ]);
  // A delivery app line on the Orders card includes its paid options (channelMoney lineGross), so
  // the lines read 3.30, 3.70 and 4.50 and add up to the 11.50 the card shows.
  assert.ok(read('src/surfaces/OrdersHub.jsx').includes('{money(isDeliveryAppSource(order.source) && !item._modsFolded ? lineGross(item) : item.price * item.qty)}'));
  // The demo menu check gives one servings summary, not one line per item.
  const mock = read('src/lib/urbanpiperMock.js');
  assert.ok(mock.includes("message: 'Deliveroo needs calories and servings on every item. 3 items have none, for example Bacon roll.'"));
  assert.ok(!mock.includes("'Deliveroo needs calories and servings for Bacon roll.'"));
});

test('guide 10: voiding an accepted UrbanPiper order asks first; when the app answers blocked, the order stays', () => {
  const st = read('src/store/index.js');
  const voidFn = st.slice(st.indexOf('voidQueueOrder: (ref, { manager, reason, _upAsked = false }) => {'), st.indexOf('const lines = voidableLines(o.items);'));
  assert.ok(voidFn.includes('if (isUrbanpiperOrder(o) && !_upAsked) {'));
  assert.ok(voidFn.includes('.then((r) => { if (voidMayGoOn(r)) goOn(); }, goOn);'), 'round 4: an already finished order goes on; a real blocked keeps it');
  assert.ok(voidFn.indexOf('return null;', voidFn.indexOf('if (isUrbanpiperOrder(o) && !_upAsked) {')) > 0, 'nothing is voided before the answer');
  assert.ok(st.includes("if (!_upAsked) pushOrderStatus(o, action, { locationId: getActiveLocationSync(), reason: `Voided: ${reason}` }).catch(() => {});"), 'never pushed twice');
});

test('an accepted card never says the app state is "new" (a tablet order arrives Placed)', () => {
  assert.deepEqual(deliveryInfoLines(UP({ upState: 'Placed', platformAccepted: true }, { status: 'prep' })).map((l) => l.text), []);
  assert.deepEqual(deliveryInfoLines(UP({ upState: 'Placed' }, { status: 'received' })).map((l) => l.text), ['Deliveroo: new']);
});
