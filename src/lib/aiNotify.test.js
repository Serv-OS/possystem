// 5.12.234: AI alerts (AI Manager release 2). The rules in _shared/aiNotify.js and the wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planAlert, cleanAlertDevice, cleanOpenUrl, isUrgent, THROTTLE_MS, FIRST_LOOK_MS } from '../../supabase/functions/_shared/aiNotify.js';
import { openUrlHere } from './aiAlerts.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-08T15:00:00Z');
const iso = (minsAgo) => new Date(NOW - minsAgo * 60000).toISOString();
const later = new Date(NOW + 86400000).toISOString();
const item = (id, minsAgo, extra = {}) => ({ id, location_id: 'P', agent: 'timesheets', title: `Item ${id}`, created_at: iso(minsAgo), expires_at: later, status: 'pending', ...extra });
const names = { P: 'Preston', L: 'Leeds' };

test('a new item: one alert, the count and the venue name', () => {
  const p = planAlert({ device: { level: 'all', last_item_at: iso(30) }, items: [item('a', 10), item('b', 5), item('old', 60)], names, nowMs: NOW });
  assert.equal(p.title, '3 things need you at Preston');
  assert.equal(p.body, 'Item b and 2 more');
  assert.equal(p.urgent, false);
  assert.equal(p.newest, iso(5));
  assert.deepEqual(p.ids.sort(), ['a', 'b']);
});

test('nothing new since the last alert: no alert', () => {
  assert.equal(planAlert({ device: { level: 'all', last_item_at: iso(1) }, items: [item('a', 10)], names, nowMs: NOW }), null);
});

test('at most one every 15 minutes, but urgent is never held back', () => {
  const dev = { level: 'all', last_item_at: iso(20), last_sent_at: iso(5) };
  assert.equal(planAlert({ device: dev, items: [item('a', 2)], names, nowMs: NOW }), null);
  const u = planAlert({ device: dev, items: [item('a', 2), item('p', 1, { agent: 'device_doctor', title: 'Kitchen printer is offline' })], names, nowMs: NOW });
  assert.equal(u.urgent, true);
  assert.match(u.title, /^Urgent: 2 things need you at Preston$/);
  assert.equal(u.body, 'Kitchen printer is offline and 1 more');
  assert.ok(planAlert({ device: { ...dev, last_sent_at: new Date(NOW - THROTTLE_MS - 1000).toISOString() }, items: [item('a', 2)], names, nowMs: NOW }));
});

test('venue closed: only urgent goes; the rest wait for opening', () => {
  const dev = { level: 'all', last_item_at: iso(30) };
  assert.equal(planAlert({ device: dev, items: [item('a', 2)], venueStatus: { P: 'closed' }, names, nowMs: NOW }), null);
  assert.ok(planAlert({ device: dev, items: [item('a', 2)], venueStatus: { P: 'unknown' }, names, nowMs: NOW }), 'no hours set counts as open');
  const u = planAlert({ device: dev, items: [item('a', 2), item('d', 1, { agent: 'device_doctor' })], venueStatus: { P: 'closed' }, names, nowMs: NOW });
  assert.equal(u.count, 1);
});

test('levels: urgent only, and off', () => {
  const items = [item('a', 2), item('d', 3, { agent: 'device_doctor', title: 'Switch offline' })];
  const u = planAlert({ device: { level: 'urgent', last_item_at: iso(30) }, items, names, nowMs: NOW });
  assert.equal(u.title, 'Urgent: 1 thing needs you at Preston');
  assert.equal(planAlert({ device: { level: 'urgent', last_item_at: iso(30) }, items: [item('a', 2)], names, nowMs: NOW }), null);
  assert.equal(planAlert({ device: { level: 'off' }, items, names, nowMs: NOW }), null);
});

test('several venues: no single venue in the title, the venue goes on the line', () => {
  const p = planAlert({ device: { level: 'all', last_item_at: iso(30) }, items: [item('a', 2), item('b', 1, { location_id: 'L' })], names, nowMs: NOW });
  assert.equal(p.title, '2 things need you');
  assert.equal(p.body, 'Leeds: Item b and 1 more');
});

test('a device that just turned on hears about the last hour only, never a flood', () => {
  const p = planAlert({ device: { level: 'all', created_at: iso(24 * 60) }, items: [item('old', 90), item('new', 20)], names, nowMs: NOW });
  assert.deepEqual(p.ids, ['new']);
  assert.equal(FIRST_LOOK_MS, 3600000);
});

test('expired or answered items are never alerted', () => {
  const p = planAlert({ device: { level: 'all', last_item_at: iso(30) }, items: [item('x', 2, { expires_at: iso(1) }), item('y', 2, { status: 'done' })], names, nowMs: NOW });
  assert.equal(p, null);
});

test('urgent means the Device doctor, or an item marked urgent', () => {
  assert.equal(isUrgent({ agent: 'device_doctor' }), true);
  assert.equal(isUrgent({ agent: 'shift_manager', payload: { urgent: true } }), true);
  assert.equal(isUrgent({ agent: 'timesheets' }), false);
});

test('turning alerts on: tokens and browser addresses are checked', () => {
  assert.equal(cleanAlertDevice({ platform: 'apns', token: 'AB'.repeat(32), level: 'all' }).row.token, 'ab'.repeat(32));
  assert.equal(cleanAlertDevice({ platform: 'apns', token: 'nope', level: 'all' }).ok, false);
  assert.equal(cleanAlertDevice({ platform: 'apns', token: 'ab'.repeat(32), level: 'loud' }).ok, false);
  const w = cleanAlertDevice({ platform: 'webpush', level: 'urgent', subscription: { endpoint: 'https://fcm.googleapis.com/fcm/send/abc123', keys: { p256dh: 'k', auth: 'a' } } });
  assert.equal(w.ok, true);
  assert.equal(w.row.level, 'urgent');
  assert.equal(cleanAlertDevice({ platform: 'webpush', subscription: { endpoint: 'http://evil', keys: { p256dh: 'k', auth: 'a' } } }).ok, false);
  assert.equal(cleanAlertDevice({ platform: 'sms' }).ok, false);
});

test('an alert only ever opens a page on our own site', () => {
  assert.equal(cleanOpenUrl('/?mode=owner'), '/?mode=owner');
  assert.equal(cleanOpenUrl('https://evil.example'), '/');
  assert.equal(cleanOpenUrl('//evil.example'), '/');
  assert.equal(cleanOpenUrl('/?x=<script>'), '/');
  assert.equal(openUrlHere({ search: '?mode=owner&x=1' }), '/?mode=owner');
  assert.equal(openUrlHere({ search: '' }), '/');
});

test('wiring: the job, the switch, the screens', () => {
  const fn = read('../../supabase/functions/ai-notify/index.ts');
  assert.match(fn, /ai_notify_cron_ok/);
  assert.match(fn, /planAlert\(/);
  assert.match(fn, /is_demo !== true/);
  const act = read('../../supabase/functions/ai-actions/index.ts');
  assert.match(act, /action === 'alerts_set'/);
  assert.match(act, /if \(caller\.pos\) return json\(\{ error: 'The POS shows these in Status\.' \}, 403\)/);
  const sql = read('../../supabase/migrations/20270113a_OPS_ai_alerts.sql');
  assert.match(sql, /cron\.schedule\('ai-notify', '\*\/5 \* \* \* \*'/);
  assert.match(sql, /revoke all on public\.ai_alert_devices from anon, authenticated/);
  for (const f of ['../backoffice/sections/AiManager.jsx', '../surfaces/owner/OwnerTodo.jsx', '../surfaces/manager/ManagerHome.jsx']) {
    assert.match(read(f), /<AiAlertsControl/, f);
  }
  assert.match(read('../../public/sw.js'), /data\.type === 'ai\.todo'/);
});

test('alerts never carry money or labour words (shared venue devices)', () => {
  const src = read('../../supabase/functions/_shared/aiNotify.js');
  assert.doesNotMatch(src.replace(/\/\/.*$/gm, ''), /labour|profit|wage/i);
});
