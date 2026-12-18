/**
 * urbanpiperStatus.test.js: order status between ServOS and UrbanPiper, both ways
 * (supabase/functions/_shared/urbanpiper-map.ts upStatusForAction, upStateToQueue, nextQueueStatus).
 * Run: `node --test "src/lib/urbanpiper/*.test.js"`.
 *
 * PLAN.md section 5: accept = Acknowledged (prep time when adjustable), ready = Food Ready
 * (Acknowledged first when not sent), collected = Dispatched for our own riders else Completed,
 * cancel = Cancelled with a reason code and only before Acknowledged. Forward only.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  upStatusForAction, upStateToQueue, nextQueueStatus, platformIgnoredStatuses, parseOrderStatusUpdate,
  STATUS_RANK, CANCEL_REASON_CODES, POS_CANCEL_ONLY_BEFORE_ACK,
} from '../../../supabase/functions/_shared/urbanpiper-map.ts';

const fixture = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const link = (over = {}) => ({ channel: 'doordash', delivery_type: 'pickup', pushed_status: null, up_state: 'Placed', prep_adjustable: false, platform_accepted: false, ...over });
const statuses = (r) => r.steps.map((s) => s.new_status);

test('accept sends Acknowledged, with the prep time when the order allows it', () => {
  assert.deepEqual(statuses(upStatusForAction('accept', link())), ['Acknowledged']);
  const r = upStatusForAction('accept', link({ prep_adjustable: true }), null, { prepMinutes: 25 });
  assert.deepEqual(r.steps, [{ new_status: 'Acknowledged', extra: { prep_time_mins: 25 } }]);
  const fixed = upStatusForAction('accept', link({ prep_adjustable: false }), null, { prepMinutes: 25 });
  assert.deepEqual(fixed.steps, [{ new_status: 'Acknowledged' }], 'no prep time when the platform does not take one');
});

test('Uber Eats takes a change to the pickup time after accept, never a total at accept (snapped to its allowed values)', () => {
  const order = { customer: { prepTime: { estimated: 20, adjustable: true, acceptable: [-10, -5, 5, 10, 15, 20] } } };
  const r = upStatusForAction('accept', link({ channel: 'ubereats', delivery_type: 'partner', prep_adjustable: true }), order, { prepMinutes: 32 });
  assert.deepEqual(r.steps, [{ new_status: 'Acknowledged' }]);
  assert.equal(r.prepTimeChange, 10, '32 asked, 20 estimated: +12, the nearest allowed is +10');
  const same = upStatusForAction('accept', link({ channel: 'ubereats', prep_adjustable: true }), order, { prepMinutes: 20 });
  assert.equal(same.prepTimeChange, null, 'no change, nothing sent');
});

test('ready sends Acknowledged first when it was never sent, then Food Ready', () => {
  assert.deepEqual(statuses(upStatusForAction('ready', link())), ['Acknowledged', 'Food Ready']);
  assert.deepEqual(statuses(upStatusForAction('ready', link({ pushed_status: 'Acknowledged' }))), ['Food Ready']);
  // the worked example: Deliveroo arrives accepted on its tablet, staff press Ready
  const dr = upStatusForAction('ready', link({ channel: 'deliveroo', delivery_type: 'partner', platform_accepted: true }));
  assert.deepEqual(statuses(dr), ['Acknowledged', 'Food Ready']);
  assert.deepEqual(dr.platformIgnores, ['Acknowledged'], 'Deliveroo does not act on Acknowledged, UrbanPiper still needs it');
});

test('collected: Dispatched when our own rider takes it, Completed for the platform rider or a pickup', () => {
  assert.deepEqual(statuses(upStatusForAction('collected', link({ delivery_type: 'self', pushed_status: 'Food Ready' }))), ['Dispatched']);
  assert.deepEqual(statuses(upStatusForAction('collected', link({ delivery_type: 'partner', pushed_status: 'Food Ready' }))), ['Completed']);
  assert.deepEqual(statuses(upStatusForAction('collected', link({ delivery_type: 'pickup', pushed_status: 'Food Ready' }))), ['Completed']);
  assert.deepEqual(statuses(upStatusForAction('delivered', link({ delivery_type: 'self', pushed_status: 'Dispatched' }))), ['Completed']);
  // the worked example: Deliveroo collected
  const dr = upStatusForAction('collected', link({ channel: 'deliveroo', delivery_type: 'partner', pushed_status: 'Food Ready' }));
  assert.deepEqual(statuses(dr), ['Completed']);
  assert.deepEqual(dr.platformIgnores, ['Completed']);
});

test('forward only: a status the order is at or past is never sent again; prep sends nothing', () => {
  assert.deepEqual(statuses(upStatusForAction('accept', link({ pushed_status: 'Acknowledged' }))), []);
  assert.deepEqual(statuses(upStatusForAction('accept', link({ pushed_status: 'Food Ready' }))), []);
  assert.deepEqual(statuses(upStatusForAction('ready', link({ pushed_status: 'Food Ready' }))), []);
  assert.deepEqual(statuses(upStatusForAction('ready', link({ pushed_status: 'Dispatched' }))), [], 'never back to Food Ready');
  assert.deepEqual(statuses(upStatusForAction('ready', link({ up_state: 'Acknowledged' }))), ['Food Ready'], 'a status UrbanPiper told us counts too');
  assert.deepEqual(statuses(upStatusForAction('prep', link())), []);
  const done = upStatusForAction('ready', link({ pushed_status: 'Completed' }));
  assert.deepEqual(done.steps, []);
  assert.equal(done.blocked, null, 'already finished is not a refusal');
  assert.equal(done.already, 'Completed');
  assert.equal(done.note, 'This order is already complete.');
  const gone = upStatusForAction('accept', link({ up_state: 'Cancelled' }));
  assert.deepEqual([gone.blocked, gone.already, gone.note, gone.steps], [null, 'Cancelled', 'This order is already cancelled.', []]);
  // the ranks are the docs' order
  assert.deepEqual(Object.keys(STATUS_RANK), ['Placed', 'Acknowledged', 'Confirmed', 'Food Ready', 'Dispatched', 'Completed', 'Cancelled']);
});

test('cancel: Cancelled with a reason code from the docs list, only before Acknowledged', () => {
  assert.equal(POS_CANCEL_ONLY_BEFORE_ACK, true);
  const r = upStatusForAction('reject', link(), null, { reasonCode: 'item_out_of_stock', message: 'No pizza dough left' });
  assert.deepEqual(r.steps, [{ new_status: 'Cancelled', reason_code: 'item_out_of_stock', message: 'No pizza dough left' }]);
  assert.equal(upStatusForAction('cancel', link(), null, { reasonCode: 'made_up' }).steps[0].reason_code, 'unspecified');
  assert.ok(CANCEL_REASON_CODES.includes('unspecified'));
  const late = upStatusForAction('cancel', link({ pushed_status: 'Acknowledged' }));
  assert.deepEqual(late.steps, []);
  assert.equal(late.blocked, 'This order is already accepted. Cancel it with DoorDash.');
});

test('Deliveroo and Just Eat do not take a cancel from the POS: the screen says where to do it', () => {
  for (const [code, name] of [['deliveroo', 'Deliveroo'], ['justeat', 'Just Eat']]) {
    const r = upStatusForAction('cancel', link({ channel: code, delivery_type: 'partner', platform_accepted: true }));
    assert.deepEqual(r.steps, []);
    assert.equal(r.blocked, `${name} does not take cancellations from the POS. Cancel the order on the ${name} tablet.`);
    assert.ok(!/[–—]/.test(r.blocked) && !/\btill\b/i.test(r.blocked));
  }
});

test('which statuses each platform ignores (docs: Aggregator Constraints)', () => {
  assert.deepEqual(platformIgnoredStatuses('deliveroo', 'partner'), ['Acknowledged', 'Completed', 'Cancelled']);
  assert.deepEqual(platformIgnoredStatuses('justeat', 'partner'), ['Acknowledged', 'Completed', 'Cancelled']);
  assert.deepEqual(platformIgnoredStatuses('ubereats', 'partner'), ['Confirmed', 'Food Ready', 'Dispatched', 'Completed']);
  assert.deepEqual(platformIgnoredStatuses('ubereats', 'self'), ['Confirmed', 'Food Ready']);
  assert.deepEqual(platformIgnoredStatuses('doordash', 'pickup'), []);
  const ue = upStatusForAction('ready', link({ channel: 'ubereats', delivery_type: 'partner' }));
  assert.deepEqual(statuses(ue), ['Acknowledged', 'Food Ready']);
  assert.deepEqual(ue.platformIgnores, ['Food Ready']);
});

test('UrbanPiper states to our queue statuses; customer_cancelled changes nothing', () => {
  assert.equal(upStateToQueue('Placed'), 'received');
  assert.equal(upStateToQueue('Acknowledged'), 'prep');
  assert.equal(upStateToQueue('Confirmed'), 'prep');
  assert.equal(upStateToQueue('Food Ready'), 'ready');
  assert.equal(upStateToQueue('Dispatched'), 'collected');
  assert.equal(upStateToQueue('Completed'), 'collected');
  assert.equal(upStateToQueue('Cancelled', true), 'cancelled');
  assert.equal(upStateToQueue('Cancelled', false), 'cancelled');
  assert.equal(upStateToQueue('customer_cancelled'), null);
  assert.equal(upStateToQueue('Something new'), null);
});

test('inbound updates only move an order forward; cancelled is final', () => {
  assert.equal(nextQueueStatus('received', 'prep'), 'prep');
  assert.equal(nextQueueStatus('ready', 'prep'), 'ready', 'a late Acknowledged never takes a ready order back');
  assert.equal(nextQueueStatus('prep', 'cancelled'), 'cancelled');
  assert.equal(nextQueueStatus('cancelled', 'ready'), 'cancelled');
  assert.equal(nextQueueStatus('collected', 'ready'), 'collected');
  assert.equal(nextQueueStatus('collected', 'cancelled'), 'cancelled', 'a platform cancel after collection still voids the sale');
  assert.equal(nextQueueStatus('prep', null), 'prep');
});

test('order_status_update samples: platform cancel, edited order, customer cancel request, Atlas complete', () => {
  const f = fixture('docs_order_status_update.json');
  const cc = parseOrderStatusUpdate(f.customer_cancelled);
  assert.equal(cc.ref, 'UP-1005226');
  assert.equal(cc.customerCancelRequest, true);
  assert.equal(cc.queueStatus, null, 'a request, not a cancel');
  assert.equal(cc.platformCancel, false);
  assert.equal(cc.channelOrderId, '1189391362');
  assert.equal(cc.storeRef, 'STR1');
  assert.equal(cc.message, 'Selected wrong delivery address');
  const pc = parseOrderStatusUpdate(f.platform_cancelled);
  assert.equal(pc.platformCancel, true);
  assert.equal(pc.queueStatus, 'cancelled');
  assert.equal(pc.prevState, 'Acknowledged');
  assert.equal(pc.at, 1797510754000);
  const ed = parseOrderStatusUpdate(f.edited);
  assert.equal(ed.isModified, true);
  assert.equal(ed.modifiedTo, 'UP-7700124');
  assert.equal(ed.platformCancel, false, 'an edit is not a platform cancel: no alert, the new order follows');
  assert.equal(ed.queueStatus, 'cancelled');
  const done = parseOrderStatusUpdate(f.completed_from_atlas);
  assert.equal(done.queueStatus, 'collected');
  assert.equal(done.isTest, true);
});
