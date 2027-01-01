// 5.12.357: staff shift texts, one a day. The rules in supabase/functions/_shared/staffTextDigest.js,
// and the places that must use them.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  zonedToUtcMs, shiftStartMs, textNow, digestAtMs, lineOf, newestPerTopic, digestText, stillWorthSending, personDue,
  STAFF_TEXT_HOUR, SOON_MS,
} from '../../supabase/functions/_shared/staffTextDigest.js';

const iso = (ms) => new Date(ms).toISOString();
const H = 60 * 60 * 1000;

test('a site clock time becomes the right moment, either side of a clock change', () => {
  assert.equal(iso(zonedToUtcMs('2027-01-04', '09:30', 'Europe/London')), '2027-01-04T09:30:00.000Z');
  assert.equal(iso(zonedToUtcMs('2027-07-04', '09:30', 'Europe/London')), '2027-07-04T08:30:00.000Z');
  assert.equal(iso(zonedToUtcMs('2027-01-04', '18:00', 'America/Denver')), '2027-01-05T01:00:00.000Z');
  assert.equal(iso(zonedToUtcMs('2027-03-28', '18:00', 'Europe/London')), '2027-03-28T17:00:00.000Z');
  assert.equal(zonedToUtcMs('not a day', '09:00', 'Europe/London'), null);
  // A bad zone reads as London, never throws.
  assert.equal(iso(zonedToUtcMs('2027-01-04', '09:30', 'Not/AZone')), '2027-01-04T09:30:00.000Z');
});

test('a shift within 24 hours is texted now, a later one waits', () => {
  const now = zonedToUtcMs('2027-01-04', '14:00', 'Europe/London');
  const tomorrowMorning = shiftStartMs({ date: '2027-01-05', start: '09:00' }, 'Europe/London');
  const saturday = shiftStartMs({ date: '2027-01-09', start: '12:00' }, 'Europe/London');
  assert.equal(textNow(tomorrowMorning, now), true);
  assert.equal(textNow(saturday, now), false);
  assert.equal(textNow(now + SOON_MS, now), true);
  assert.equal(textNow(now + SOON_MS + 60000, now), false);
  assert.equal(textNow(null, now), true, 'no shift to go by: now, as before');
  assert.equal(textNow(now - H, now), true, 'a shift already started: now');
});

test('a line asked before 6pm goes at 6pm that day; after 6pm, at 6pm the next day', () => {
  assert.equal(STAFF_TEXT_HOUR, 18);
  const at = (d, t, tz) => digestAtMs(zonedToUtcMs(d, t, tz), tz);
  assert.equal(iso(at('2027-01-04', '14:00', 'Europe/London')), '2027-01-04T18:00:00.000Z');
  assert.equal(iso(at('2027-01-04', '17:59', 'Europe/London')), '2027-01-04T18:00:00.000Z');
  assert.equal(iso(at('2027-01-04', '18:00', 'Europe/London')), '2027-01-05T18:00:00.000Z');
  assert.equal(iso(at('2027-01-04', '23:30', 'Europe/London')), '2027-01-05T18:00:00.000Z');
  // A US site: 6pm on its own clock (Denver is 7 hours behind UTC in winter).
  assert.equal(iso(at('2027-01-04', '09:00', 'America/Denver')), '2027-01-05T01:00:00.000Z');
  // Month end.
  assert.equal(iso(at('2027-01-31', '20:00', 'Europe/London')), '2027-02-01T18:00:00.000Z');
});

test('the example: five edits on Monday afternoon are one text at 6pm', () => {
  const tz = 'Europe/London';
  const rows = [1, 2, 3, 4, 5].map((n) => ({
    id: n, topic: 'week:2027-01-04', created_at: iso(zonedToUtcMs('2027-01-04', `1${n}:00`, tz)),
    shift_start_at: iso(zonedToUtcMs('2027-01-06', '09:00', tz)), message: `Hi Sam, your rota for w/c 4 to 10 Jan has changed (version ${n})`,
  }));
  assert.equal(personDue(rows, tz, zonedToUtcMs('2027-01-04', '17:45', tz)), false);
  assert.equal(personDue(rows, tz, zonedToUtcMs('2027-01-04', '18:00', tz)), true);
  const kept = newestPerTopic(rows);
  assert.equal(kept.length, 1);
  assert.match(digestText('Corner Cafe', kept), /version 5/);
});

test('a waiting line goes early when its shift comes within 24 hours', () => {
  const tz = 'Europe/London';
  const rows = [{ id: 1, created_at: iso(zonedToUtcMs('2027-01-04', '19:00', tz)), shift_start_at: iso(zonedToUtcMs('2027-01-05', '20:00', tz)) }];
  assert.equal(personDue(rows, tz, zonedToUtcMs('2027-01-04', '19:30', tz)), false);
  assert.equal(personDue(rows, tz, zonedToUtcMs('2027-01-04', '20:00', tz)), true);
});

test('only the newest line about each thing, oldest first', () => {
  const rows = [
    { id: 3, topic: 'req-1', created_at: '2027-01-04T12:00:00Z', message: 'asked' },
    { id: 4, topic: 'req-1', created_at: '2027-01-04T15:00:00Z', message: 'decided' },
    { id: 2, topic: null, created_at: '2027-01-04T10:00:00Z', message: 'a' },
    { id: 1, topic: null, created_at: '2027-01-04T10:00:00Z', message: 'b' },
  ];
  assert.deepEqual(newestPerTopic(rows).map((r) => r.id), [1, 2, 4]);
});

test('one line is sent as it is; several go under one heading', () => {
  const one = [{ message: 'Corner Cafe: an open shift is up for grabs, Sat 9 Jan, 12:00 to 20:00. Open the staff app to claim it.' }];
  assert.equal(digestText('Corner Cafe', one), one[0].message);
  const two = [...one, { message: 'Corner Cafe: the shift Sun 10 Jan, 10:00 to 18:00 is yours. See it in the staff app.' }];
  assert.equal(digestText('Corner Cafe', two), [
    'Corner Cafe: 2 updates about your shifts:',
    '- An open shift is up for grabs, Sat 9 Jan, 12:00 to 20:00. Open the staff app to claim it.',
    '- The shift Sun 10 Jan, 10:00 to 18:00 is yours. See it in the staff app.',
  ].join('\n'));
  assert.equal(digestText('x', []), '');
  assert.equal(lineOf('Other Place: hello', 'Corner Cafe'), 'Other Place: hello');
});

test('a long day is cut short with "and N more"', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ message: `Corner Cafe: an open shift is up for grabs, day ${i + 1}, 12:00 to 20:00. Open the staff app to claim it.` }));
  const t = digestText('Corner Cafe', rows);
  assert.ok(t.length <= 600, `too long: ${t.length}`);
  assert.match(t, /^Corner Cafe: 12 updates about your shifts:/);
  assert.match(t, /\nAnd \d+ more\. Open the staff app to see them\.$/);
});

test('an open shift someone took, or one taken off, is left out of the 6pm text', () => {
  const now = Date.parse('2027-01-04T18:00:00Z');
  const open = { kind: 'open', shift_id: 's1', shift_start_at: '2027-01-09T12:00:00Z' };
  assert.equal(stillWorthSending(open, { now, shift: { staff_id: null, status: 'published' } }), true);
  assert.equal(stillWorthSending(open, { now, shift: { staff_id: 'someone', status: 'published' } }), false);
  assert.equal(stillWorthSending(open, { now, shift: null }), false, 'taken off the rota');
  assert.equal(stillWorthSending(open, { now, shift: undefined }), true, 'not read: kept');
  const dropped = { kind: 'open', shift_id: 's1', request_id: 'r1', shift_start_at: '2027-01-09T12:00:00Z' };
  assert.equal(stillWorthSending(dropped, { now, request: { status: 'open' } }), true);
  assert.equal(stillWorthSending(dropped, { now, request: { status: 'pending' } }), false);
  assert.equal(stillWorthSending(dropped, { now, request: null }), false);
  // Anything whose shift has started is left out; a decision is kept.
  assert.equal(stillWorthSending({ kind: null, shift_start_at: '2027-01-04T17:00:00Z' }, { now }), false);
  assert.equal(stillWorthSending({ kind: null, shift_start_at: '2027-01-09T12:00:00Z' }, { now }), true);
});

// The places that send staff shift texts all go through the one rule.
const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('every shift text passes its shift, so the one a day rule applies', () => {
  const portal = read('supabase/functions/staff-portal/openShifts.ts');
  const approve = read('supabase/functions/manager-approve/index.ts');
  for (const src of [portal, approve]) {
    const calls = src.match(/notifyStaff\([^;]*\)\)?;/g) || [];
    assert.ok(calls.length >= 5);
    for (const c of calls) assert.match(c, /shift(: sh)?[,}]|, top\)/, `no shift in: ${c.slice(0, 120)}`);
  }
  const rota = read('src/backoffice/sections/workforce/WfRota.jsx');
  assert.doesNotMatch(rota, /wf\.sendStaffSms\(/, 'the Rota no longer texts staff straight from the browser');
  assert.match(rota, /wf\.notifyStaffShifts\(ctx\.locationId, smsItems\)/);
  assert.match(rota, /return wf\.notifyStaffShifts\(ctx\.locationId, items\)/);
});

test('the app alert goes first and a person it reached is not texted', () => {
  const src = read('supabase/functions/_shared/staffNotify.ts');
  assert.match(src, /const reached = await pushFirst\(/);
  assert.match(src, /if \(p\?\.id && reached\.has\(p\.id\)\) continue;/);
  assert.match(src, /rest\('wf_staff_text_queue', \{ method: 'POST'/);
  // A line the waiting list could not take is texted now.
  assert.match(src, /else for \(const q of toQueue\) \{ toText\.push\(\{ to: q\.mobile \}\); nowIds\.push\(q\.staff_id\); \}/);
  const digest = read('supabase/functions/staff-texts-digest/index.ts');
  assert.match(digest, /if \(reached\.has\(staffId\)\) \{ await finish\(ids, 'pushed'\)/);
  assert.match(digest, /staff_texts_cron_ok/);
});

// Review fixes (1 Jan 2027).
test('a line sent now drops the older waiting lines on the same topic; the 6pm run takes lines before sending', () => {
  const src = read('supabase/functions/_shared/staffNotify.ts');
  assert.match(src, /await dropOlderWaiting\(venue\.id, \[\.\.\.reached, \.\.\.nowIds\], opts\.topic\);/);
  // Only the native staff app counts as "has the app".
  assert.match(src, /d\.app === 'staff' && d\.platform === 'apns'/);
  // US: one consent read, and the reason named (not turned on, or replied STOP).
  assert.match(src, /error: choice\.get\(to\) === 'stopped' \? STAFF_STOPPED_WORDS : STAFF_NOT_ON_WORDS/);
  const digest = read('supabase/functions/staff-texts-digest/index.ts');
  assert.match(digest, /const taken = await claim\(/);
  assert.match(digest, /person\.status === 'leaver' \|\| person\.status === 'onHold'/);
  const approve = read('supabase/functions/manager-approve/index.ts');
  assert.match(approve, /textNotPicked\(venue\.name, sh, country\), \{ ref: own, shift: sh, topic: own \}/);
});

test('someone who asked for an open shift since is not told it is up for grabs', () => {
  const now = Date.parse('2027-01-04T18:00:00Z');
  const open = { kind: 'open', shift_id: 's1', shift_start_at: '2027-01-09T12:00:00Z' };
  assert.equal(stillWorthSending(open, { now, shift: { staff_id: null, status: 'published' }, asked: true }), false);
  assert.equal(stillWorthSending(open, { now, shift: { staff_id: null, status: 'published' }, asked: false }), true);
});
