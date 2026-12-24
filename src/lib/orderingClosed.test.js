/**
 * orderingClosed.test.js: Close ordering early (5.12.345). A channel closed from the POS until the
 * next trading day, folded into the opening hours the kiosk and customer pages already use.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ORDERING_CHANNELS, channelForMode, cleanClosedState, closedUntilFor, withClosedUntil,
  closedEarlyActive, dayStartText, fetchOrderingClosed, readOrderingClosed, setOrderingClosed,
} from './orderingClosed.js';
import { isOpenNow, nextOpensAt } from './openingHours.js';
import { buildCollectionSlots } from './online/collectionSlots.js';

const tz = 'Europe/London';
const day = [{ open: '09:00', close: '22:00' }];
const hours = { weekly: { sun: day, mon: day, tue: day, wed: day, thu: day, fri: day, sat: day }, closedDates: [] };
// Mon 2 Nov 2026 15:00 London (GMT). Closed at 15:00 until Tue 06:00.
const now = new Date('2026-11-02T15:00:00Z');
const until = new Date('2026-11-03T06:00:00Z');

test('channels and modes', () => {
  assert.deepEqual(ORDERING_CHANNELS, ['kiosk', 'online', 'qr']);
  assert.equal(channelForMode('online'), 'online');
  assert.equal(channelForMode('qr'), 'qr');
  assert.equal(channelForMode('counter'), 'qr');
  assert.equal(channelForMode('gift'), null);
  assert.equal(channelForMode('book'), null);
});

test('cleanClosedState keeps only known, future times', () => {
  const raw = { kiosk: until.toISOString(), online: '2026-11-01T00:00:00Z', qr: 'nonsense', other: until.toISOString() };
  assert.deepEqual(cleanClosedState(raw, now), { kiosk: until.toISOString() });
  assert.deepEqual(cleanClosedState(null, now), {});
  assert.deepEqual(cleanClosedState([until.toISOString()], now), {});
});

test('closedUntilFor answers a Date only while it runs', () => {
  const st = { kiosk: until.toISOString() };
  assert.equal(closedUntilFor(st, 'kiosk', now).getTime(), until.getTime());
  assert.equal(closedUntilFor(st, 'online', now), null);
  assert.equal(closedUntilFor(st, 'kiosk', new Date(until.getTime() + 1)), null);
  assert.equal(closedUntilFor(null, 'kiosk', now), null);
});

test('open hours read closed while closed early, and open again at the trading day start', () => {
  assert.equal(isOpenNow(hours, tz, now).open, true);
  const h = withClosedUntil(hours, until);
  assert.equal(closedEarlyActive(h, now), true);
  const st = isOpenNow(h, tz, now);
  assert.equal(st.open, false);
  assert.equal(st.reason, 'closed_early');
  // The plain hours are not changed.
  assert.equal(hours.closedUntil, undefined);
  // Next open: Tue 09:00, the first window after the closed time ends.
  assert.equal(nextOpensAt(h, tz, now).toISOString(), '2026-11-03T09:00:00.000Z');
  // After the closed time it reads the hours as normal.
  assert.equal(isOpenNow(h, tz, new Date('2026-11-03T10:00:00Z')).open, true);
  assert.equal(closedEarlyActive(h, new Date('2026-11-03T10:00:00Z')), false);
});

test('a site open across the trading day start opens again right at it', () => {
  const allDay = [{ open: '00:00', close: '00:00' }];   // open round the clock (overnight window)
  const h24 = { weekly: { sun: allDay, mon: allDay, tue: allDay, wed: allDay, thu: allDay, fri: allDay, sat: allDay } };
  const h = withClosedUntil(h24, until);
  assert.equal(isOpenNow(h, tz, now).open, false);
  assert.equal(nextOpensAt(h, tz, now).toISOString(), until.toISOString());
});

test('order ahead times start after the closed time', () => {
  const loc = { opening_hours: withClosedUntil(hours, until), currency: 'GBP' };
  const slots = buildCollectionSlots(loc, tz, 15, 2, now);
  assert.ok(slots.length > 0);
  assert.ok(slots.every((x) => Date.parse(x.iso) >= until.getTime()));
  assert.equal(slots[0].iso, '2026-11-03T09:00:00.000Z');
  // Without the close, today's later times are offered.
  const plain = buildCollectionSlots({ opening_hours: hours, currency: 'GBP' }, tz, 15, 2, now);
  assert.equal(plain[0].iso, '2026-11-02T15:15:00.000Z');
});

test('withClosedUntil leaves hours alone with no time or a bad time', () => {
  assert.equal(withClosedUntil(hours, null), hours);
  assert.equal(withClosedUntil(hours, 'nope'), hours);
  assert.equal(withClosedUntil(null, until).closedUntil, until.toISOString());
});

test('dayStartText', () => {
  assert.equal(dayStartText('05:30'), '05:30');
  assert.equal(dayStartText('5:30'), '06:00');
  assert.equal(dayStartText(''), '06:00');
  assert.equal(dayStartText('24:00'), '06:00');
});

test('reads never throw; a failed read is null (fetch) or open (read)', async () => {
  const bad = { rpc: async () => ({ data: null, error: { message: 'down' } }) };
  const throws = { rpc: async () => { throw new Error('offline'); } };
  assert.equal(await fetchOrderingClosed(bad, 'x', now), null);
  assert.equal(await fetchOrderingClosed(throws, 'x', now), null);
  assert.deepEqual(await readOrderingClosed(bad, 'x', now), {});
  assert.deepEqual(await readOrderingClosed(null, 'x', now), {});
  assert.deepEqual(await readOrderingClosed(bad, null, now), {});
  const good = { rpc: async (fn, args) => ({ data: fn === 'ordering_closed_state' && args.p_location_id === 'x' ? { qr: until.toISOString() } : null, error: null }) };
  assert.deepEqual(await fetchOrderingClosed(good, 'x', now), { qr: until.toISOString() });
});

test('setOrderingClosed sends the right call and reads the answer', async () => {
  let sent = null;
  const ok = { rpc: async (fn, args) => { sent = { fn, args }; return { data: { ok: true, by: 'Mo', state: { kiosk: '2999-01-01T06:00:00Z' } }, error: null }; } };
  const r = await setOrderingClosed(ok, { opsLocationId: 'L', channels: ['kiosk'], close: true, pin: 1234, dayStart: 'bad' });
  assert.equal(sent.fn, 'set_ordering_closed');
  assert.deepEqual(sent.args, { p_location_id: 'L', p_channels: ['kiosk'], p_close: true, p_pin: '1234', p_day_start: '06:00' });
  assert.equal(r.ok, true);
  assert.equal(r.by, 'Mo');
  assert.ok(r.state.kiosk);

  const wrong = { rpc: async () => ({ data: { ok: false, error: 'That PIN is not a manager at this site.', pin: 'wrong' }, error: null }) };
  assert.deepEqual(await setOrderingClosed(wrong, { opsLocationId: 'L', channels: ['qr'], close: true, pin: '1' }),
    { ok: false, error: 'That PIN is not a manager at this site.', pin: 'wrong' });

  const missing = { rpc: async () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.set_ordering_closed' } }) };
  assert.match((await setOrderingClosed(missing, { opsLocationId: 'L', channels: ['qr'], close: true, pin: '1' })).error, /update to the database/);

  assert.equal((await setOrderingClosed(ok, { opsLocationId: null, channels: ['qr'], close: true, pin: '1' })).ok, false);
});

test('a read that hangs counts as open after the time limit', async () => {
  const hangs = { rpc: () => new Promise(() => {}) };
  const t0 = Date.now();
  assert.equal(await fetchOrderingClosed(hangs, 'x', now, 50), null);
  assert.deepEqual(await readOrderingClosed(hangs, 'x', now, 50), {});
  assert.ok(Date.now() - t0 < 1000);
});
