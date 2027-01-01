// The US number is registered with the carriers for two things (Twilio campaign, approved 17 Dec 2026): order
// texts to a guest who ordered on a restaurant's online ordering page, and work texts to staff who checked the
// box in the staff app (US_STAFF_TEXTS_ON, staffTexts.test.js). Everything else must stay off it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { usTextAllowed } from '../../supabase/functions/_shared/usTexts.js';
import { smsLogRow, logSms, CODE_LOG_WORDS } from '../../supabase/functions/_shared/smsLog.js';

const root = new URL('../../supabase/functions/', import.meta.url);
const read = (p) => readFileSync(new URL(p, root), 'utf8');
const US = '+16283770000'; const STAFF = new Set(['rota_notification', 'open_shift', 'announcement', 'chat_urgent']); const UK = '+447000000000';

test('from the US number: online order texts go, everything else does not', () => {
  for (const type of ['order_confirmation', 'order_ready']) {
    assert.equal(usTextAllowed({ from: US, usFrom: US, type, source: 'online' }), true, type);
    for (const source of ['pos', 'kiosk', 'qr', 'catering', 'hubrise', '', null, undefined, 'Online ']) {
      assert.equal(usTextAllowed({ from: US, usFrom: US, type, source }), false, `${type} from ${source}`);
    }
  }
  for (const type of ['rota_notification', 'announcement', 'custom', 'welcome', 'marketing', 'waitlist', 'booking_confirmation', 'booking_reminder',
    'delivery_tracking', 'review_ask', 'review_reply', 'status_update', 'order_status', 'otp', '', undefined]) {
    assert.equal(usTextAllowed({ from: US, usFrom: US, type, source: 'online' }), false, String(type));
    if (!STAFF.has(type)) assert.equal(usTextAllowed({ from: US, usFrom: US, type, source: 'online', staffConsent: true, staffOn: true }), false, `${type} with the staff switch on`);
  }
});

test('the UK number is never touched, nor is anything when no US number is set', () => {
  for (const type of ['rota_notification', 'welcome', 'marketing', 'order_ready', undefined]) {
    assert.equal(usTextAllowed({ from: UK, usFrom: US, type }), true);
    assert.equal(usTextAllowed({ from: UK, usFrom: '', type }), true);
    assert.equal(usTextAllowed({ from: US, usFrom: '', type }), true);
  }
});

test('every place that sends through Twilio asks the rule first', () => {
  const files = [];
  const walk = (d) => { for (const e of readdirSync(new URL(d, root), { withFileTypes: true })) { if (e.isDirectory()) walk(`${d}${e.name}/`); else if (/\.(ts|js)$/.test(e.name)) files.push(`${d}${e.name}`); } };
  walk('./');
  const senders = files.filter((f) => /api\.twilio\.com\/[^`'"]*Messages\.json/.test(read(f)));
  assert.deepEqual(senders.sort(), ['./_shared/marketingDeliver.ts', './marketing-send/index.ts', './send-sms/index.ts', './send-welcome/index.ts']);
  for (const f of senders) {
    const s = read(f);
    assert.ok(s.indexOf('if (!usTextAllowed(') > 0 && s.indexOf('if (!usTextAllowed(') < s.search(/fetch\((twilioUrl|url|`https:\/\/api\.twilio\.com)/), f);
  }
});

test('the order source is believed only from our own server, and order-notify sends the stored one', () => {
  const sms = read('./send-sms/index.ts');
  assert.match(sms, /=== SERVICE_ROLE;\n/);
  assert.match(sms, /source: fromServer \? \(body\.order_source \|\| null\) : null/);
  const order = read('./order-notify/index.ts');
  assert.match(order, /const source = String\(order\.source \|\| ''\);/);
  assert.match(order, /sendSmsViaFn\(phone, smsBody, locationId, messageType, source\)/);
});

test('a US welcome text carries the way to opt out', () => {
  // 1 Jan 2027: both the custom and the one part default welcome end through finish() = withStopWords.
  const fn = read('./send-welcome/index.ts');
  assert.match(fn, /const finish = \(t: string\) => withStopWords\(t, loc\?\.currency \?\? null\);/);
  assert.match(fn, /finish\(dropEmptyLinkLines\(rendered\.body\)\)/);
  assert.match(fn, /fitWelcomeSms\(\{ firstName, venueName, portalUrl, finish \}\)/);
});

test('the text log row has every column the table needs, and a sign in code is never in it', async () => {
  const r = smsLogRow({ locationId: 'l', to: '+447700900000', from: UK, message: 'Hi', type: 'welcome', referenceId: 'c', ok: true, sid: 'SM1', segments: '2', at: new Date('2026-12-16T12:00:00Z') });
  assert.deepEqual(r, { location_id: 'l', to_number: '+447700900000', from_number: UK, message: 'Hi', type: 'welcome', reference_id: 'c', status: 'sent',
    sent_at: '2026-12-16T12:00:00.000Z', provider_message_id: 'SM1', segments: 2, error: null });
  assert.equal(smsLogRow({ locationId: null, to: '+1', ok: true }), null);
  assert.equal(smsLogRow({ locationId: 'l', to: '+1', ok: false, from: '' }).from_number, 'unknown');
  assert.match(read('./loyalty-otp/index.ts'), /message: CODE_LOG_WORDS, type: 'otp'/);
  assert.doesNotMatch(CODE_LOG_WORDS, /\d/);
  const quiet = console.error; console.error = () => {};
  try {
    assert.equal(await logSms({ from: () => ({ insert: async () => ({ error: { code: '42703' } }) }) }, { locationId: 'l', to: '+1', ok: true }), false);
    assert.equal(await logSms({ from: () => { throw new Error('down'); } }, { locationId: 'l', to: '+1', ok: true }), false);
  } finally { console.error = quiet; }
});

test('a refused text is final: a marketing workflow moves on, and an alert is emailed or stops', () => {
  const one = read('./marketing-send/index.ts'); const batch = read('./_shared/marketingDeliver.ts');
  assert.match(one, /if \(msg === US_TEXT_WORDS\) \{\n\s+const r = await logRow\(\{ status: 'unreachable'/);
  assert.match(batch, /const status = msg === US_TEXT_WORDS \? 'unreachable' : 'failed';/);
  // workflow-engine retries only 'failed'; every other refusal moves the person on
  assert.match(read('./_shared/workflow-engine.ts'), /!r\.ok && r\.status === 'failed'/);
  const esc = read('./ops-escalate/index.ts');
  assert.doesNotMatch(esc, /invokeFn\('send-sms'/);
  assert.match(esc, /if \(never && !toEmail\.length\) toEmail = emails;/);
  assert.match(esc, /if \(final\) await sb\.from\('ops_alerts'\)\.update\(\{ escalation_step: MAX_STEPS \}\)/);
  assert.match(esc, /if \(never && !hr\?\.email\) await sb\.from\('ops_alerts'\)\.update\(\{ escalation_step: 1 \}\)/);
});
