// US staff texts (Peter, 16 Dec 2026): the box in the staff app, who has said yes, and the rule that only a
// yes, read by our server, lets a text go. The Twilio campaign and www.serv-os.app/sms quote these words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { STAFF_TEXT_TICK, staffTextWords, staffTextBody, isStaffText, staffTextConsent, newestChoices, saveStopped, phoneEnd } from '../../supabase/functions/_shared/staffTexts.js';
import { US_STAFF_TEXTS_ON, usTextAllowed, usTextRefusal, notTextedWords, US_TEXT_WORDS, US_TEXT_CODE, STAFF_NOT_ON_WORDS, STAFF_NOT_ON_CODE, STAFF_STOPPED_WORDS, TWILIO_STOPPED } from '../../supabase/functions/_shared/usTexts.js';
import { withStopWords } from '../../supabase/functions/_shared/regionPack.js';
import { textOpenShift } from '../../supabase/functions/_shared/openShiftRules.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const US = '+16283770000';

test('the words are pinned: if they change, the proof page and the campaign change with them', () => {
  assert.equal(STAFF_TEXT_TICK, 'Text me my schedule and shift changes');
  assert.equal(staffTextWords('Test Pizza'), 'By checking this box you agree to get texts from ServOS Staff about your schedule, shift changes, shift swaps and team messages at Test Pizza. Message frequency varies. Msg & data rates may apply. Reply STOP to opt out, HELP for help.');
  assert.match(staffTextWords(['Sandy', 'Provo', 'Sandy']), /messages at Sandy and Provo\. Message/);
  assert.match(staffTextWords(['Sandy', 'Provo', 'Daybreak']), /at Sandy, Provo and Daybreak\./);
  assert.match(staffTextWords(''), /at your venue\./);
});

test('the switch is on (campaign approved 17 Dec 2026), and nobody is texted without their own yes', () => {
  assert.equal(US_STAFF_TEXTS_ON, true);
  assert.equal(usTextAllowed({ from: US, usFrom: US, type: 'rota_notification', staffConsent: true }), true);
  assert.equal(usTextAllowed({ from: US, usFrom: US, type: 'rota_notification' }), false);
  assert.deepEqual(usTextRefusal({ type: 'rota_notification' }), { error: STAFF_NOT_ON_WORDS, code: STAFF_NOT_ON_CODE });
  assert.equal(usTextAllowed({ from: US, usFrom: US, type: 'rota_notification', staffConsent: true, staffOn: false }), false);
  assert.deepEqual(usTextRefusal({ type: 'rota_notification', staffOn: false }), { error: US_TEXT_WORDS, code: US_TEXT_CODE });
});

test('with the switch on: a yes lets the staff texts go, and only those', () => {
  const on = (type, staffConsent) => usTextAllowed({ from: US, usFrom: US, type, staffConsent, staffOn: true });
  for (const t of ['rota_notification', 'open_shift', 'announcement', 'chat_urgent']) {
    assert.equal(on(t, true), true, t);
    for (const no of [false, undefined, null, 'true', 1]) assert.equal(on(t, no), false, `${t} ${no}`);
  }
  for (const t of ['custom', 'welcome', 'marketing', 'exit_survey', 'status_update', 'otp', 'waitlist', 'order_ready']) { assert.equal(on(t, true), false, t); assert.equal(isStaffText(t), false, t); }
  assert.equal(usTextAllowed({ from: US, usFrom: US, type: 'order_ready', source: 'online', staffOn: true }), true);
  assert.deepEqual(usTextRefusal({ type: 'announcement', staffOn: true }), { error: STAFF_NOT_ON_WORDS, code: STAFF_NOT_ON_CODE });
  assert.equal(usTextRefusal({ type: 'custom', staffOn: true }).code, US_TEXT_CODE);
});

test('every US staff text starts with who it is from and ends with STOP', () => {
  const sh = { date: '2026-12-18', start: '17:00', finish: '23:00' };
  const out = withStopWords(staffTextBody(textOpenShift('Test Pizza', sh, 'US')), 'USD');
  assert.equal(out, 'ServOS Staff: Test Pizza: an open shift is up for grabs, Fri Dec 18, 5:00 PM to 11:00 PM. Open the staff app to claim it. Reply STOP to opt out.');
  assert.equal(staffTextBody('ServOS Staff: Hi'), 'ServOS Staff: Hi');
  const sms = read('supabase/functions/send-sms/index.ts');
  assert.match(sms, /const staffText = !!SMS_FROM_US && fromNumber === SMS_FROM_US && isStaffText\(body\.type\);/);
  assert.match(sms, /const staffConsent = staffText && US_STAFF_TEXTS_ON \? await staffTextConsent\(sb, body\.location_id, phone\) : false;/);
  assert.doesNotMatch(sms, /body\.(staff_?consent|consent)/i, 'a yes is never taken from the caller');
  const longest = withStopWords(staffTextBody('x'.repeat(1550)), 'USD');
  assert.ok(longest.length <= 1600, String(longest.length));
});

// A stand in for the database: filters, order by id descending, limit.
function db(tables, { fail = null } = {}) {
  const inserted = [];
  const from = (name) => {
    const f = []; let order = null; let lim = null;
    const run = () => {
      if (fail === name) return { data: null, error: { code: '42P01' } };
      let rows = (tables[name] || []).filter((r) => f.every((x) => x(r)));
      if (order) rows = [...rows].sort((a, b) => b[order] - a[order]);
      return { data: lim ? rows.slice(0, lim) : rows, error: null };
    };
    const q = { select: () => q, eq: (c, v) => { f.push((r) => r[c] === v); return q; }, neq: (c, v) => { f.push((r) => r[c] !== v); return q; },
      in: (c, v) => { f.push((r) => v.includes(r[c])); return q; }, order: (c) => { order = c; return q; }, limit: (n) => { lim = n; return q; },
      insert: async (rows) => { if (fail === name) return { error: { code: '42P01' } }; for (const r of rows) { inserted.push(r); (tables[name] ||= []).push({ id: (tables[name].length || 0) + 1, ...r }); } return { error: null }; },
      then: (ok, no) => Promise.resolve(run()).then(ok, no) };
    return q;
  };
  return { from, inserted };
}

test('consent is the newest choice for that number at that venue, and any doubt is no', async () => {
  const row = (id, staff_id, consented, phone = '+18015550142', location_id = 'L1') => ({ id, staff_id, consented, phone, location_id });
  const ask = (rows, opts) => staffTextConsent(db({ wf_staff_text_consents: rows }, opts), 'L1', '+18015550142');
  assert.equal(await ask([row(1, 'a', true)]), true);
  assert.equal(await ask([row(1, 'a', true), row(2, 'a', false)]), false);
  assert.equal(await ask([row(1, 'a', false), row(2, 'a', true)]), true);
  assert.equal(await ask([row(1, 'a', true, '+18015559999')]), false);
  assert.equal(await ask([row(1, 'a', true, undefined, 'L2')]), false);
  assert.equal(await ask([]), false);
  assert.equal(await ask([row(1, 'a', true)], { fail: 'wf_staff_text_consents' }), false);
  assert.equal(newestChoices([{ staff_id: 'a', consented: false }, { staff_id: 'a', consented: true }]).get('a').consented, false);
});

test('the staff app box: US sites only, one ask for every US site, saved for themselves in the exact words', async () => {
  const { textBox, saveTextChoice } = await import('../../supabase/functions/staff-portal/textConsent.ts');
  const tables = () => ({
    locations: [{ id: 'L1', name: 'Sandy', currency: 'USD' }, { id: 'L2', name: 'Provo', currency: 'USD' }, { id: 'UK', name: 'Leeds', currency: 'GBP' }, { id: 'X', name: 'New', currency: null }],
    wf_staff: [{ id: 's1', org_id: 'o', location_id: 'L1', person_id: 'p', status: 'active', mobile: '(801) 555-0142' }, { id: 's2', org_id: 'o', location_id: 'L2', person_id: 'p', status: 'active', mobile: '801 555 0142' },
      { id: 's3', org_id: 'o', location_id: 'UK', person_id: 'p', status: 'active', mobile: '07700 900123' }, { id: 's4', org_id: 'o', location_id: 'L2', person_id: 'p', status: 'leaver', mobile: '801 555 0142' }],
    wf_staff_text_consents: [],
  });
  const t = tables(); const sb = db(t); const me = t.wf_staff[0];
  const box = await textBox(sb, me);
  assert.deepEqual({ ...box, words: undefined }, { phone: '(801) 555-0142', phoneEnd: '0142', words: undefined, choice: null, live: true, startTo: null });
  assert.equal(box.words, staffTextWords(['Sandy', 'Provo']));
  const seen = { words: box.words, phoneEnd: box.phoneEnd };
  assert.match((await saveTextChoice(sb, me, true, { ...seen, words: 'old words' })).error, /changed since/);
  // the stored mobile moved after the screen was drawn: refused in words that name the new one
  for (const end of ['9999', '', undefined]) assert.equal((await saveTextChoice(sb, me, true, { ...seen, phoneEnd: end })).error, 'Your mobile on file has changed. It now ends 0142. Nothing was saved: check the number and choose again.');
  assert.equal(sb.inserted.length, 0);
  assert.deepEqual(await saveTextChoice(sb, me, true, seen), {});
  assert.deepEqual(sb.inserted.map((r) => [r.staff_id, r.location_id, r.phone, r.consented, r.source, r.words === box.words]), [['s1', 'L1', '+18015550142', true, 'staff_app', true], ['s2', 'L2', '+18015550142', true, 'staff_app', true]]);
  assert.equal((await textBox(sb, me)).choice, 'on');
  await saveTextChoice(sb, me, false);
  assert.equal((await textBox(sb, me)).choice, 'off');
  // STOP: a yes becomes a no at every site on that number, and Me says how to start again
  await saveTextChoice(sb, me, true, seen);
  assert.equal(await saveStopped(sb, '+18015550142'), 2);
  const stopped = await textBox(sb, me);
  assert.equal(stopped.choice, 'off'); assert.notEqual(stopped.startTo, null);
  assert.deepEqual(sb.inserted.slice(-2).map((r) => [r.staff_id, r.consented, r.source, r.words === box.words]), [['s2', false, 'stopped', true], ['s1', false, 'stopped', true]]);
  assert.equal(await saveStopped(sb, '+18015550142'), 0, 'a no is not written twice');
  assert.equal(await saveStopped(db(tables(), { fail: 'wf_staff_text_consents' }), '+18015550142'), 0);
  await saveTextChoice(sb, me, true, seen);
  assert.equal((await textBox(sb, me)).startTo, null, 'back on once they choose again');
  t.wf_staff_text_consents.push({ id: 99, staff_id: 's1', phone: '+18015550142', consented: false, source: 'number_changed' });
  assert.equal((await textBox(sb, me)).choice, null, 'asked again after a number change');
  // no box: a UK or unknown venue, no mobile, or no table yet
  for (const staff of [{ id: 'u', org_id: 'o', location_id: 'UK', mobile: '07700 900123' }, { id: 'x', org_id: 'o', location_id: 'X', mobile: '+18015550142' }, { id: 'n', org_id: 'o', location_id: 'L1', mobile: null }]) {
    assert.equal(await textBox(db(tables()), staff), null);
    assert.ok((await saveTextChoice(db(tables()), staff, true, {})).error);
  }
  assert.equal(await textBox(db(tables(), { fail: 'wf_staff_text_consents' }), me), null);
});

test('the box is never checked for them, and the login is made without it', () => {
  const app = read('src/surfaces/StaffSurface.jsx'); const ui = read('src/staff/StaffTexts.jsx'); const portal = read('supabase/functions/staff-portal/index.ts');
  assert.match(app, /const \[wantTexts, setWantTexts\] = useState\(false\);/);
  assert.match(ui, /const \[tick, setTick\] = useState\(false\);/);
  assert.match(app, /disabled=\{busy \|\| !p1 \|\| p1\.length < MIN_PASSWORD_LENGTH \|\| p1 !== p2\}/, 'Create my login does not look at the box');
  assert.match(portal, /if \(typeof body\.texts === 'boolean'\) \{\n\s+try \{ await saveTextChoice/);
  const set = portal.indexOf("if (action === 'texts_set')");
  assert.ok(set > portal.indexOf("const staff = await staffFromJwt(req);\n    if (!staff) return json({ error: 'not signed in' }, 401);"), 'only for the person signed in');
  assert.match(portal.slice(portal.indexOf("if (action === 'invite_texts')"), portal.indexOf("if (action === 'accept_invite')")), /\{ phoneEnd: box\.phoneEnd, words: box\.words \}/, 'before sign in only the end of the number is shown');
});

test('a manager is told who was not texted, by name', () => {
  assert.equal(notTextedWords([]), '');
  assert.equal(notTextedWords([{ name: 'Sam', error: 'Twilio HTTP 500' }, { name: 'Ann' }]), '');
  assert.equal(notTextedWords([{ name: 'Sam', error: US_TEXT_WORDS }]), 'Nobody was texted: texts to US staff are not switched on yet');
  assert.equal(notTextedWords([{ name: 'Sam', error: STAFF_NOT_ON_WORDS }, { name: 'Ann', error: STAFF_NOT_ON_WORDS }]), 'Not texted, because they have not turned on texts in the staff app: Sam, Ann');
  assert.equal(notTextedWords(['A', 'B', 'C', 'D', 'E'].map((name) => ({ name, error: STAFF_NOT_ON_WORDS }))), 'Not texted, because they have not turned on texts in the staff app: A, B, C and 2 more');
});

test('a person who replied STOP is named as opted out, and only staff texts read that answer', () => {
  assert.equal(notTextedWords([{ name: 'Sam', error: STAFF_STOPPED_WORDS }]), 'Not texted, because they opted out by replying STOP: Sam');
  assert.equal(notTextedWords([{ name: 'Sam', error: STAFF_STOPPED_WORDS }, { name: 'Ann', error: STAFF_NOT_ON_WORDS }]), 'Not texted, because they have not turned on texts in the staff app: Ann. Not texted, because they opted out by replying STOP: Sam');
  assert.equal(TWILIO_STOPPED, 21610);
  assert.match(read('supabase/functions/send-sms/index.ts'), /if \(staffText && Number\(result\?\.code\) === TWILIO_STOPPED\) \{\n\s+await saveStopped\(sb, phone\);/);
  assert.match(read('supabase/migrations/20270131a_OPS_staff_text_consents.sql'), /'staff_app', 'number_changed', 'left', 'stopped'/);
  assert.equal(phoneEnd('(801) 555-0142'), '0142');
});

test('the US customer display does not promise a text that is not sent', () => {
  const s = read('src/surfaces/CustomerDisplaySurface.jsx');
  assert.match(s, /activeUsWords\(\) \? `You're earning points with \$\{venueName\} on this order\.` : `We've texted you a link/);
});

test('the database file keeps every choice and no login can touch it', () => {
  const sql = read('supabase/migrations/20270131a_OPS_staff_text_consents.sql');
  assert.match(sql, /revoke all on table public\.wf_staff_text_consents from public, anon, authenticated, service_role;\ngrant select, insert on table public\.wf_staff_text_consents to service_role;/);
  assert.match(sql, /enable row level security/);
});
