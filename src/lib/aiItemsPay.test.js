// 5.12.311: the AI's action items and pay. The morning brief's bullets were already hidden from someone who
// may not see pay, but a note such as "Labour ran at 34%" reached them in Action items. One rule now
// (_shared/aiActions.js itemForLevel), run here inside the functions that ship: ai-actions (list, history,
// decide), ai-notify (what a phone is sent), ai-device-doctor (the POS Status drawer) and the list
// ai-assistant reads back. The Supabase client is a stand in over plain rows, and so is the push.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { stripTypeScriptTypes } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

import { briefForLevel, itemForLevel, itemsForLevel } from '../../supabase/functions/_shared/aiActions.js';
import { customerFindings, quietDayFinding, runOutFinding, stockFindings } from '../../supabase/functions/_shared/opsAgents.js';
import { planAlert } from '../../supabase/functions/_shared/aiNotify.js';
import { splitItems } from './aiActions.js';
import { todoPill } from './ownerTodo.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const note = (title, why = '', more = {}) => ({ kind: 'note', title, why, payload: {}, ...more });

// ── the rule ─────────────────────────────────────────────────────────────────────────────────
test('a note about pay is left out for anyone who may not see pay; someone who may gets the same row', () => {
  const pay = [note('Labour ran at 34%'), note('Labor ran at 34%'), note('A slow Tuesday', 'Wages were 41% of sales.'), note('Margin is down on pizza'), note('Busy week', 'Look at overtime.'), note('A look back', '', { payload: { display: ['Payroll £4,100'] } })];
  for (const n of pay) {
    for (const level of ['view', 'none', undefined, null]) assert.equal(itemForLevel(n, level), null, n.title);
    assert.equal(itemForLevel(n, 'full'), n, 'the very same row');
  }
  const other = note('Reply to Sam', 'A quick reply wins people back.');
  assert.equal(itemForLevel(other, 'view'), other);
  assert.deepEqual(itemsForLevel([...pay, other], 'view'), [other]);
  assert.equal(itemsForLevel(pay, 'full').length, pay.length);
  assert.deepEqual(itemsForLevel(null, 'view'), []);
});

test('any other item keeps its title and buttons, and loses only a why that names pay', () => {
  const sheet = { id: 't', kind: 'timesheet.approve', title: "Approve Sam's timesheet", why: 'Two hours of overtime.', payload: { target_id: 'x' } };
  assert.deepEqual(itemForLevel(sheet, 'view'), { ...sheet, why: '' });
  assert.equal(sheet.why, 'Two hours of overtime.', 'the stored row is not touched');
  assert.equal(itemForLevel(sheet, 'full'), sheet);
  const plain = { ...sheet, why: 'A normal shift.' };
  assert.equal(itemForLevel(plain, 'view'), plain);
});

test('the brief and the items use one list of pay words and one level rule', () => {
  for (const w of ['labour', 'labor', 'wage', 'wages', 'payroll', 'pay bill', 'staff cost', 'staffing costs', 'profit', 'margin', 'overtime']) {
    assert.equal(itemForLevel(note(`The ${w} line`), 'view'), null, w);
    assert.equal(briefForLevel({ bullets: [{ text: `The ${w} line` }] }, 'view').bullets.length, 0, w);
  }
  assert.equal((read('supabase/functions/_shared/aiActions.js').match(/const LABOUR_WORDS =/g) || []).length, 1);
});

test('ordinary stock, menu, booking and review notes still reach a supervisor', () => {
  const nowMs = Date.parse('2026-12-16T12:00:00Z');
  const stock = stockFindings({ lines: [], invoices: [], earlier: [], nowMs, today: '2026-12-16', waste: [...Array(8)].flatMap((_, i) => [{ item_name: 'Flour', cost: 300, business_day: '2026-12-15' }, { item_name: 'Flour', cost: 5, business_day: `2026-11-${String(10 + i).padStart(2, '0')}` }]) });
  const people = customerFindings({ nowMs, bookings: [{ id: 'b', booking_date: '2026-12-16', start_time: '19:00', covers: 12, status: 'confirmed', customer: { name: 'A B' } }], reviews: [] });
  const notes = [...stock, ...people, note('Margherita is sold out at 3 of 4 sites', 'Looks like a supply problem.'), note('Test Dairy put prices up: Mozzarella 12%', 'Check the invoice.')].filter(Boolean);
  assert.ok(notes.length >= 3);
  assert.deepEqual(itemsForLevel(notes, 'view'), notes);
  // none of the fixed notes the agents write holds a pay word: only the AI's own words, or a name or a
  // guest's review quoted in one, can
  for (const f of ['opsAgents.js', 'shiftManager.js', 'deviceDoctor.js']) {
    const words = read(`supabase/functions/_shared/${f}`).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n');
    assert.doesNotMatch(words, /\b(labou?r|wages?|payroll|pay bill|staff cost|staffing costs?|profit|margin|overtime)\b/i, f);
  }
  assert.ok(typeof quietDayFinding === 'function' && typeof runOutFinding === 'function');
  // the known cost of one rule: a review that uses the word is left out for a supervisor
  assert.equal(itemForLevel(note("Reply to Sam's 2 star review", '"They only care about profit". A quick reply wins people back.'), 'view'), null);
});

// ── the functions that ship ──────────────────────────────────────────────────────────────────
const VENUE = '10000000-0000-4000-8000-000000000001';
const ORG = 'c0000000-0000-4000-8000-000000000001';
const ID = (n) => `20000000-0000-4000-8000-00000000000${n}`;
const inHours = (h) => new Date(Date.now() + h * 36e5).toISOString();
const row = (n, more) => ({ id: ID(n), org_id: ORG, location_id: VENUE, agent: 'morning_brief', kind: 'note', target_key: null, why: '', payload: {}, status: 'pending', created_at: inHours(-0.1), expires_at: inHours(9), result: null, ...more });
const rows = () => [
  row(1, { title: 'Labour ran at 34%', why: 'Usually 28%.' }),
  row(2, { title: 'Kitchen fridge needs a look', why: 'It was warm twice.' }),
  row(3, { kind: 'timesheet.approve', title: "Approve Sam's timesheet", why: 'Long shift with overtime.', payload: { target_id: ID(9) } }),
  row(4, { title: 'Wages were high last week', status: 'done', decided_by_name: 'Ann' }),
  row(5, { title: 'Menu board was off', status: 'done', decided_by_name: 'Ann' }),
];

function makeDb(tables, users = {}, rpc = {}) {
  const from = (t) => {
    const st = { op: 'select', f: [], one: false, lim: null };
    const ok = (r) => st.f.every((x) => x(r));
    const run = () => {
      let list = (tables[t] ||= []).filter(ok);
      if (st.op === 'update') list.forEach((r) => Object.assign(r, st.p));
      if (st.op === 'insert') { tables[t].push(st.p); list = [st.p]; }
      if (st.lim != null) list = list.slice(0, st.lim);
      return { data: st.one ? (list[0] ? { ...list[0] } : null) : list.map((r) => ({ ...r })), error: null };
    };
    const add = (fn) => { st.f.push(fn); return q; };
    const q = {
      select: () => q, order: () => q, range: () => q, not: (k) => add((r) => r[k] != null), limit: (n) => { st.lim = n; return q; },
      update: (p) => { st.op = 'update'; st.p = p; return q; }, insert: (p) => { st.op = 'insert'; st.p = p; return q; },
      eq: (k, v) => add((r) => r[k] === v), neq: (k, v) => add((r) => r[k] !== v), in: (k, v) => add((r) => v.includes(r[k])), is: (k, v) => add((r) => (r[k] ?? null) === v),
      gt: (k, v) => add((r) => r[k] > v), gte: (k, v) => add((r) => r[k] >= v), lt: (k, v) => add((r) => r[k] < v), lte: (k, v) => add((r) => r[k] <= v), or: () => q,
      maybeSingle: async () => { st.one = true; return run(); }, single: async () => { st.one = true; return run(); },
      then: (a, b) => Promise.resolve(run()).then(a, b),
    };
    return q;
  };
  return { from, tables, rpc: async (n, a) => (rpc[n] ? rpc[n](a) : { data: null, error: { message: 'no function' } }), auth: { getUser: async (t) => ({ data: { user: users[t] || null } }) } };
}

const ENV = { SUPABASE_URL: 'https://ops.test', SUPABASE_SERVICE_ROLE_KEY: 'service-key', PLATFORM_SUPABASE_URL: 'https://platform.test', PLATFORM_SUPABASE_SERVICE_ROLE_KEY: 'platform-key' };
const dbs = {}; const pushed = [];
globalThis.__pay = {
  createClient: (url) => new Proxy({}, { get: (_t, p) => dbs[url][p] }),
  sendPush: async (device, message) => { pushed.push({ device: device.id, ...message }); return { ok: true }; },
};
async function load(fn) {
  const file = path.join(ROOT, 'supabase/functions', fn, 'index.ts');
  let src = fs.readFileSync(file, 'utf8')
    .replace("import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';", 'const createClient = (...a) => globalThis.__pay.createClient(...a);')
    .replace("import { secondStepRefusal } from '../_shared/second-step.ts';", 'const secondStepRefusal = async () => null;')
    .replace("import { sendPush } from '../_shared/push.ts';", 'const sendPush = (...a) => globalThis.__pay.sendPush(...a);');
  src = src.replace(/from '(\.\.?\/[^']+)'/g, (_m, rel) => `from '${pathToFileURL(path.resolve(path.dirname(file), rel)).href}'`);
  assert.doesNotMatch(src, /from 'https:/, `${fn}: an import the test cannot stand in for`);
  const out = path.join(os.tmpdir(), `pay-${fn}-${process.pid}-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(out, stripTypeScriptTypes(src, { mode: 'strip' }));
  let handler = null;
  globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => { handler = h; } };
  try { await import(pathToFileURL(out).href); } finally { fs.rmSync(out, { force: true }); }
  return async (body, token, headers = {}) => {
    const res = await handler(new Request('https://ops.test/f', { method: 'POST', headers: { 'content-type': 'application/json', Authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body) }));
    return { status: res.status, body: await res.json() };
  };
}
function world(items = rows()) {
  dbs[ENV.PLATFORM_SUPABASE_URL] = makeDb({ locations: [{ id: 'p1', ops_location_id: VENUE, name: 'Test Pizza', timezone: 'Europe/London', currency: 'GBP', business_day_start: '06:00', opening_hours: null }] });
  return (dbs[ENV.SUPABASE_URL] = makeDb({
    ai_actions: items, ai_briefs: [], device_doctor_state: [], ai_settings: [], ai_agent_settings: [],
    locations: [{ id: VENUE, org_id: ORG, name: 'Test Pizza', currency: 'GBP', is_demo: false }],
    user_profiles: [{ id: 'u-owner', role: 'owner', org_id: ORG }, { id: 'u-view', role: 'viewer', org_id: ORG }],
    user_locations: [{ user_id: 'u-owner', location_id: VENUE }, { user_id: 'u-view', location_id: VENUE }],
    ops_devices: [{ id: 'd', device_uid: 'u-phone', location_id: VENUE, active: true, claimed_at: 'x' }],
    devices: [{ id: 'pos', name: 'POS 1', device_uid: 'u-pos', location_id: VENUE, status: 'active', bound_via: 'code' }],
    staff_members: [{ id: 's1', name: 'Mo', role: 'manager', pin: '1111', location_id: VENUE, active: true }, { id: 's2', name: 'Su', role: 'supervisor', pin: '2222', location_id: VENUE, active: true }],
    ai_alert_devices: [
      { id: 'shared', app: 'manager', location_id: VENUE, level: 'all', platform: 'apns', token: 'a', last_item_at: inHours(-1) },
      { id: 'owner', app: 'office', user_id: 'u-owner', level: 'all', platform: 'webpush', token: 'b', last_item_at: inHours(-1) },
      { id: 'viewer', app: 'office', user_id: 'u-view', level: 'all', platform: 'webpush', token: 'c', last_item_at: inHours(-1) },
    ],
  }, { owner: { id: 'u-owner' }, view: { id: 'u-view' }, phone: { id: 'u-phone', is_anonymous: true }, pos: { id: 'u-pos', is_anonymous: true } }));
}
const PAY = /labour|wages|overtime/i;
const titles = (b) => b.items.map((i) => i.title);

test('ai-actions list and history: no pay note and no pay why for a supervisor or a view login; an owner and a manager see every word', async () => {
  const call = await load('ai-actions');
  for (const history of [false, true]) {
    for (const [who, token, extra] of [['a view login', 'view', {}], ['a supervisor PIN', 'phone', { ops_location_id: VENUE, pin: '2222' }]]) {
      world();
      const { status, body } = await call({ action: 'list', history, ...extra }, token);
      assert.equal(status, 200, `${who}: ${body.error}`);
      assert.deepEqual(titles(body), ['Kitchen fridge needs a look', "Approve Sam's timesheet", 'Menu board was off'], who);
      assert.equal(body.items[1].why, '', 'the why that names pay is gone');
      assert.doesNotMatch(JSON.stringify(body), PAY, who);
      // the badge counts what they can see
      assert.equal(todoPill({ waiting: splitItems(body.items).waiting }).title, '2 things need you');
    }
    for (const [who, token, extra] of [['an owner', 'owner', {}], ['a manager PIN', 'phone', { ops_location_id: VENUE, pin: '1111' }]]) {
      const db = world();
      const { body } = await call({ action: 'list', history, ...extra }, token);
      assert.deepEqual(titles(body), rows().map((r) => r.title), who);
      assert.equal(body.items[2].why, 'Long shift with overtime.', who);
      assert.equal(body.items[2].can_decide, true);
      assert.deepEqual(db.tables.ai_actions.map((r) => [r.title, r.why, r.status]), rows().map((r) => [r.title, r.why, r.status]), 'nothing stored changed');
    }
  }
});

test('only a pay note waiting: the list is empty and the badge says All done, never 1 to do and nothing there', async () => {
  const call = await load('ai-actions');
  world([rows()[0]]);
  const { body } = await call({ action: 'list' }, 'view');
  assert.deepEqual(body.items, []);
  assert.equal(todoPill({ waiting: splitItems(body.items).waiting }).kind, 'clear');
});

test('ai-actions decide: a pay note cannot be answered, or read back, by someone never shown it', async () => {
  const call = await load('ai-actions');
  let db = world();
  let r = await call({ action: 'decide', id: ID(1), decision: 'yes' }, 'view');
  assert.deepEqual([r.status, r.body], [404, { error: 'That action item was not found.' }]);
  assert.equal(db.tables.ai_actions[0].status, 'pending', 'still waiting for someone who may');
  r = await call({ action: 'decide', id: ID(2), decision: 'yes' }, 'view');
  assert.equal(r.body.item.status, 'done', 'an ordinary note is theirs to clear');
  db = world();
  r = await call({ action: 'decide', id: ID(1), decision: 'yes' }, 'owner');
  assert.deepEqual([r.body.item.title, r.body.item.why, r.body.item.status], ['Labour ran at 34%', 'Usually 28%.', 'done']);
  assert.deepEqual([db.tables.ai_actions[0].title, db.tables.ai_actions[0].why], ['Labour ran at 34%', 'Usually 28%.'], 'the audit log keeps every word');
});

test('ai-notify: a shared Manager device and a view login never hear of a pay note, in words or in the count; an owner does', async () => {
  const call = await load('ai-notify');
  world([rows()[0], rows()[1]]); pushed.length = 0;
  const { body } = await call({ action: 'cron' }, 'service-key');
  assert.equal(body.sent, 3, JSON.stringify(body));
  const of = (id) => pushed.find((p) => p.device === id);
  for (const id of ['shared', 'viewer']) {
    assert.deepEqual([of(id).title, of(id).body, of(id).data.count], ['1 thing needs you at Test Pizza', 'Kitchen fridge needs a look', 1], id);
  }
  assert.equal(of('owner').title, '2 things need you at Test Pizza');
  assert.equal(of('owner').data.count, 2);
  // only a pay note waiting: the shared device gets nothing at all
  world([rows()[0]]); pushed.length = 0;
  await call({ action: 'cron' }, 'service-key');
  assert.deepEqual(pushed.map((p) => p.device), ['owner']);
  assert.match(pushed[0].body, /Labour ran at 34%/);
  assert.equal(planAlert({ device: { level: 'all' }, items: [], nowMs: Date.now() }), null);
});

test('ai-device-doctor status (the POS Status drawer, no PIN): the same rule on what waits and what was fixed', async () => {
  const call = await load('ai-device-doctor');
  const doctor = (n, more) => row(n, { agent: 'device_doctor', target_key: `printer:${n}`, ...more });
  const items = () => [doctor(1, { title: 'Kitchen printer is off', why: 'No paper.' }), doctor(2, { title: 'Printer by the wages office', why: 'Payroll slips print there.' })];
  world(items());
  let r = await call({ action: 'status', ops_location_id: VENUE }, 'pos');
  assert.equal(r.status, 200, r.body.error);
  assert.deepEqual(r.body.notes.map((n) => n.title), ['Kitchen printer is off']);
  world(items());
  r = await call({ action: 'status', ops_location_id: VENUE }, 'owner');
  assert.equal(r.body.notes.length, 2);
});

test('every function that reads an item\'s words for a person goes through the rule', () => {
  const list = fs.readdirSync(path.join(ROOT, 'supabase/functions')).filter((f) => f !== '_shared' && fs.existsSync(path.join(ROOT, 'supabase/functions', f, 'index.ts')));
  const reads = list.filter((f) => /from\('ai_actions'\)\.select\((ITEM_COLS|'[^']*(title|why)[^']*')\)/.test(read(`supabase/functions/${f}/index.ts`)));
  assert.deepEqual(reads.sort(), ['ai-actions', 'ai-assistant', 'ai-device-doctor', 'ai-notify'], 'a new reader must use itemsForLevel, then join this list');
  for (const f of reads) assert.match(read(`supabase/functions/${f}/index.ts`), /items?ForLevel\(/, f);
  const actions = read('supabase/functions/ai-actions/index.ts');
  assert.doesNotMatch(actions.slice(actions.indexOf('Deno.serve')), /(title|why): (item|flipped|finished|closed)\./, 'shape is the only way an item is written out');
  assert.match(read('supabase/functions/ai-assistant/index.ts'), /pending: pd\.error \? \[\] : itemsForLevel\(pd\.data, level\)/);
  assert.match(read('supabase/functions/ai-assistant/index.ts'), /deviceHealthFor\(id, venues\[id\]\.clock\.timeZone, caller\.level\)/);
  assert.doesNotMatch(read('supabase/functions/manager-snapshot/index.ts'), /ai_actions|ai_briefs/, 'the snapshot holds no AI items');
  // the tables are closed to browsers: the functions above are the only way out
  assert.match(read('supabase/migrations/20270109a_OPS_ai_actions.sql'), /revoke all on public\.ai_actions from anon, authenticated;/);
});
