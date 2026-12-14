// 5.12.227: the Device doctor heals a moved printer by itself when SURE, and shows itself in the POS
// Status drawer (Peter: "the device doctor should be part of the POS under status so it can self
// heal and you can see that"). Pure rules, the Status view model, and wiring.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as dd from '../../supabase/functions/_shared/deviceDoctor.js';
import { mayDecide, MANAGER_DECIDES_WORDS } from '../../supabase/functions/_shared/aiActions.js';
import { headline, waitingButtons, pinWords, loadDoctorStatus, runDoctorCheck } from './deviceDoctorStatus.js';
import { DOCTOR_LEVELS, setDoctorLevel } from './aiActions.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
const LOC = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const J1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const NOW = Date.parse('2026-12-07T21:45:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const mac = 'aa:bb:cc:00:11:22';
const UNREACH = 'connect EHOSTUNREACH (No route to host)';
const kitchen = { id: 'prn-1', location_id: LOC, name: 'Kitchen', connection: 'network', ip: '10.0.0.104', port: 9100, mac };
const bar = { id: 'prn-2', location_id: LOC, name: 'Bar', connection: 'network', ip: '10.0.0.105', port: 9100, mac: 'aa:bb:cc:00:11:33' };
const downHealth = { printer_id: 'prn-1', status: 'offline', last_success_at: ago(60), last_error_at: ago(5), last_error: UNREACH };
const okHealth = { printer_id: 'prn-1', status: 'online', last_success_at: ago(1), last_error_at: ago(30), last_error: UNREACH };
const client = (m, ip) => dd.clientOf({ mac: m, ip, is_wired: true, network_id: 'net1' });
const move = (newIp = '10.0.0.112') => ({
  kind: 'printer.update_ip', target_key: 'prn-1', title: `Kitchen printer moved from 10.0.0.104 to ${newIp}`, why: 'x',
  payload: { printer_id: 'prn-1', printer_name: 'Kitchen printer', old_ip: '10.0.0.104', new_ip: newIp, mac, network_id: 'net1' }, ttlMs: dd.WRITE_TTL_MS,
});
const down = dd.printerState({ printer: kitchen, health: downHealth, nowMs: NOW });
const sure = (over = {}) => dd.sureMove({ proposal: move(), printer: kitchen, state: down, clients: [client(mac, '10.0.0.112')], printers: [kitchen, bar], recent: [], nowMs: NOW, ...over });

describe('the "sure" rule for a printer move', () => {
  test('one MAC, one new address, failing at the old one, nobody else at the new one: sure', () => {
    assert.equal(down.state, 'down');
    assert.deepEqual(sure(), { sure: true, why: 'sure' });
  });
  test('the MAC seen at two addresses is not sure', () => {
    assert.equal(sure({ clients: [client(mac, '10.0.0.112'), client(mac, '10.0.0.113')] }).sure, false);
  });
  test('the MAC not seen, or seen at another address than the finding, is not sure', () => {
    assert.equal(sure({ clients: [] }).sure, false);
    assert.equal(sure({ clients: [client(mac, '10.0.0.113')] }).sure, false);
    assert.equal(sure({ clients: null }).sure, false, 'UniFi not read');
  });
  test('another device at the new address, or another printer set to it, is not sure', () => {
    assert.equal(sure({ clients: [client(mac, '10.0.0.112'), client('aa:bb:cc:00:11:99', '10.0.0.112')] }).sure, false);
    assert.equal(sure({ printers: [kitchen, { ...bar, ip: '10.0.0.112' }] }).sure, false);
  });
  test('not failing at the old address (printing, or a fault that is not "away") is not sure', () => {
    assert.equal(sure({ state: dd.printerState({ printer: kitchen, health: okHealth, nowMs: NOW }) }).sure, false);
    assert.equal(sure({ state: { state: 'down', fault: 'permission' } }).sure, false);
    assert.equal(sure({ state: null }).sure, false);
  });
  test('the POS already moved, or a different hardware address learned, is not sure', () => {
    assert.equal(sure({ printer: { ...kitchen, ip: '10.0.0.120' } }).sure, false);
    assert.equal(sure({ printer: { ...kitchen, mac: 'aa:bb:cc:00:11:44' } }).sure, false);
    assert.equal(sure({ printer: { ...kitchen, mac: null } }).sure, false);
  });
  test('a self heal that failed lately is not tried again by itself (it becomes a suggestion)', () => {
    const failed = { kind: 'printer.update_ip', target_key: 'prn-1', status: 'failed', decided_by_kind: 'automatic', finished_at: ago(20) };
    assert.equal(sure({ recent: [failed] }).sure, false);
    assert.equal(sure({ recent: [{ ...failed, finished_at: ago(60 * 7) }] }).sure, true, 'after the cool off it may try again');
    assert.equal(sure({ recent: [{ ...failed, decided_by_kind: 'staff_pin' }] }).sure, true, 'a manager\'s failed Yes does not stop it');
  });
  test('never anything but a printer move', () => {
    assert.equal(dd.sureMove({ proposal: { kind: 'print.retry', payload: { printer_id: 'prn-1', job_ids: [J1] } } }).sure, false);
    assert.deepEqual([...dd.HEAL_KINDS], ['printer.update_ip']);
  });
});

describe('heal, suggest, off', () => {
  const retry = { kind: 'print.retry', target_key: 'prn-1', payload: { printer_id: 'prn-1', job_ids: [J1] } };
  const fixed = dd.fixedIpProposal(kitchen, mac, '10.0.0.112', 'net1');
  const n = { kind: 'note', target_key: 'printer:prn-2', payload: {} };
  const plan = (autonomy) => dd.healPlan({ autonomy, proposals: [move(), retry, fixed, n], printers: [kitchen, bar], states: { 'prn-1': down }, clients: [client(mac, '10.0.0.112')], recent: [], nowMs: NOW });
  test('nothing stored is heal; anything unknown is heal; off and suggest are kept', () => {
    assert.equal(dd.doctorAutonomyOf(undefined), 'heal');
    assert.equal(dd.doctorAutonomyOf('act'), 'heal');
    assert.equal(dd.doctorAutonomyOf('SUGGEST'), 'suggest');
    assert.equal(dd.doctorAutonomyOf('off'), 'off');
    assert.equal(dd.DOCTOR_DEFAULT_AUTONOMY, 'heal');
  });
  test('heal: only the sure move runs by itself; reprint, keep fixed and notes stay suggestions', () => {
    const p = plan('heal');
    assert.deepEqual(p.heal.map((x) => x.kind), ['printer.update_ip']);
    assert.deepEqual(p.suggest.map((x) => x.kind), ['print.retry', 'unifi.fixed_ip', 'note']);
  });
  test('heal: a move it is not sure of waits for a Yes', () => {
    const p = dd.healPlan({ autonomy: 'heal', proposals: [move()], printers: [kitchen, bar], states: { 'prn-1': down }, clients: [client(mac, '10.0.0.112'), client(mac, '10.0.0.113')], nowMs: NOW });
    assert.equal(p.heal.length, 0);
    assert.equal(p.suggest.length, 1);
  });
  test('suggest: everything waits for a Yes; off: nothing at all', () => {
    assert.equal(plan('suggest').heal.length, 0);
    assert.equal(plan('suggest').suggest.length, 4);
    assert.deepEqual(plan('off'), { heal: [], suggest: [] });
  });
  test('the self heal row: approved, decided by the doctor itself, for the audit log', () => {
    const row = dd.healRow(move(), { orgId: OTHER, locationId: LOC, nowMs: NOW });
    assert.equal(row.status, 'approved');
    assert.equal(row.agent, 'device_doctor');
    assert.equal(row.decided_by_name, 'Device doctor (automatic)');
    assert.equal(row.decided_by_kind, 'automatic');
    assert.equal(row.location_id, LOC);
    assert.equal(row.payload.new_ip, '10.0.0.112');
  });
});

describe('the POS Status view', () => {
  const doneAuto = { id: 'x1', agent: 'device_doctor', kind: 'printer.update_ip', status: 'done', decided_by_kind: 'automatic', decided_by_name: 'Device doctor (automatic)', finished_at: '2026-12-07T21:40:00Z', payload: { printer_name: 'Kitchen printer', new_ip: '10.0.0.112' }, result: { ok: true, new_ip: '10.0.0.112' } };
  const doneYes = { id: 'x2', agent: 'device_doctor', kind: 'print.retry', status: 'done', decided_by_kind: 'staff_pin', decided_by_name: 'Sam', finished_at: '2026-12-07T21:42:00Z', payload: { printer_name: 'Kitchen printer' }, result: { reprinted: 3 } };
  const waitRetry = { id: 'w1', agent: 'device_doctor', kind: 'print.retry', status: 'pending', title: 'Reprint 3 stuck tickets on the Kitchen printer', why: 'Check first.', target_key: 'prn-1', payload: { display: ['Kitchen ticket, table 4'] } };
  const appNote = { id: 'w2', agent: 'device_doctor', kind: 'note', status: 'pending', title: 'Bar POS is on an old version of ServOS (5.12.220)', target_key: 'app:dev-1', payload: {} };
  const netNote = { id: 'w3', agent: 'device_doctor', kind: 'note', status: 'pending', title: 'Access point Bar AP is offline', target_key: 'netdev:aa', payload: {} };
  const view = (over = {}) => dd.statusView({
    state: { last_run_at: ago(4), network_checked_at: ago(4), unifi_error: null }, printers: [kitchen, bar], health: [okHealth], jobs: [],
    pending: [waitRetry, appNote, netNote], history: [doneAuto, doneYes], hasBinding: true, autonomy: null, nowMs: NOW, timeZone: 'Europe/London', ...over,
  });
  test('what the doctor fixed by itself reads "fixed by Device doctor", with the time on the venue clock', () => {
    const v = view();
    assert.deepEqual(v.fixed[0], { at: '21:40', words: 'Kitchen printer moved to 10.0.0.112: fixed by Device doctor', auto: true, ok: true, id: 'x1' });
    assert.equal(v.fixed[1].words, '3 stuck tickets sent to the Kitchen printer again: fixed after Sam said Yes');
    assert.equal(v.fixed[1].auto, false);
  });
  test('a self heal that did not work is shown too, plainly', () => {
    const v = view({ history: [{ ...doneAuto, status: 'failed', result: { error: 'UniFi cannot see the printer now. Nothing was changed: check its power and cable.' } }] });
    assert.match(v.fixed[0].words, /^Tried to move the Kitchen printer to 10\.0\.0\.112 by itself, but did not: UniFi cannot see/);
    assert.equal(v.fixed[0].ok, false);
  });
  test('the last check, each printer, the network and old versions; waiting items have buttons, notes do not', () => {
    const v = view();
    assert.equal(v.last_words, 'Last check 4 minutes ago (21:41).');
    assert.equal(v.level, 'heal');
    assert.deepEqual(v.printers.map((p) => [p.name, p.state]), [['Kitchen printer', 'ok'], ['Bar printer', 'unknown']]);
    assert.deepEqual(v.old_app, ['Bar POS is on an old version of ServOS (5.12.220)']);
    assert.deepEqual(v.network_down, ['Access point Bar AP is offline']);
    assert.deepEqual(v.waiting.map((w) => w.id), ['w1']);
    assert.deepEqual(v.waiting[0].lines, ['Kitchen ticket, table 4']);
    assert.equal(view({ state: null }).last_words, 'Not checked yet.');
  });
  test('UniFi: read OK, key refused (with where to fix it), could not be read, not connected', () => {
    assert.equal(view().unifi.tone, 'ok');
    const refused = view({ state: { last_run_at: ago(4), unifi_error: 'UniFi answered 401 (the UniFi key was refused)' } }).unifi;
    assert.equal(refused.tone, 'bad');
    assert.match(refused.fix, /Back Office, Customers, WiFi/);
    assert.equal(view({ state: { last_run_at: ago(4), unifi_error: 'The UniFi key could not be read' } }).unifi.tone, 'bad');
    assert.equal(view({ state: { last_run_at: ago(4), unifi_error: 'UniFi answered 502 (UniFi did not answer)' } }).unifi.tone, 'warn');
    assert.equal(view({ hasBinding: false }).unifi.tone, 'none');
  });
  test('Check now: once a minute', () => {
    assert.equal(dd.checkNowWait(null, NOW), 0);
    assert.equal(dd.checkNowWait(new Date(NOW - 20000).toISOString(), NOW), 40);
    assert.equal(dd.checkNowWait(new Date(NOW - 61000).toISOString(), NOW), 0);
  });
  test('the headline and the buttons', () => {
    const v = view();
    assert.equal(headline(v).tone, 'bad');   // an old app and a network device
    assert.equal(headline({ ...v, old_app: [], network_down: [], waiting: [] }).text, 'All OK');
    assert.equal(headline({ ...v, old_app: [], network_down: [] }).text, '1 waiting for a manager');
    assert.equal(headline({ level: 'off' }).tone, 'none');
    assert.equal(waitingButtons('print.retry').yes, 'Reprint');
    assert.equal(waitingButtons('unifi.fixed_ip').yes, 'Keep it fixed');
    assert.match(pinWords({ title: 'Reprint 3' }, 'yes'), /manager PIN/);
  });
  test('words a venue sees: no dashes, never "till", UK English', () => {
    const words = JSON.stringify([view(), Object.values(dd.AUTONOMY_WORDS), DOCTOR_LEVELS]);
    assert.doesNotMatch(words, /[–—]|\btills?\b/i);
    const ui = read('src/components/StatusDrawerDeviceDoctor.jsx');
    const shown = ui.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
    assert.doesNotMatch(shown, /[–—]|\btills?\b/i);
    assert.doesNotMatch(shown, /[\u{1F300}-\u{1FAFF}☀-➿]/u, 'icons, never emoji');
  });
});

describe('the screens talk to the server', () => {
  test('status and check now send this venue only; a refusal comes back in words with the wait', async () => {
    const calls = [];
    const inv = async (name, opts) => { calls.push([name, opts.body]); return opts.body.action === 'run' ? { data: { error: 'Try again in 40 seconds.', wait: 40 } } : { data: { ok: true, level: 'heal' } }; };
    const s = await loadDoctorStatus(inv, { opsLocationId: LOC });
    assert.equal(s.ok, true);
    const r = await runDoctorCheck(inv, { opsLocationId: LOC });
    assert.deepEqual(r, { ok: false, error: 'Try again in 40 seconds.', wait: 40 });
    assert.deepEqual(calls, [['ai-device-doctor', { action: 'status', ops_location_id: LOC }], ['ai-device-doctor', { action: 'run', ops_location_id: LOC }]]);
  });
  test('the level switch sends only a known level', async () => {
    const calls = [];
    const inv = async (name, opts) => { calls.push(opts.body); return { data: { ok: true, device_doctor: { level: opts.body.autonomy } } }; };
    assert.equal((await setDoctorLevel(inv, 'act')).ok, false);
    assert.deepEqual(await setDoctorLevel(inv, 'suggest'), { ok: true, level: 'suggest' });
    assert.deepEqual(calls, [{ action: 'set_agent', agent: 'device_doctor', autonomy: 'suggest' }]);
  });
});

describe('who decides on the POS', () => {
  test('a POS with a staff PIN sees the item and is told a manager decides; a manager PIN may', () => {
    const item = { location_id: LOC, kind: 'print.retry', agent: 'device_doctor' };
    const staff = { kind: 'device', pos: true, level: 'none', allowed: [LOC], mayApprove: false };
    assert.deepEqual(mayDecide(staff, item), { ok: false, error: MANAGER_DECIDES_WORDS, status: 403 });
    assert.deepEqual(mayDecide({ ...staff, level: 'full', mayApprove: true }, item), { ok: true });
    assert.equal(mayDecide({ ...staff, mayApprove: true }, { ...item, location_id: OTHER }).ok, false, 'never another venue');
  });
});

describe('wiring', () => {
  const doctor = code(read('supabase/functions/ai-device-doctor/index.ts'));
  const actions = code(read('supabase/functions/ai-actions/index.ts'));
  const caller = code(read('supabase/functions/_shared/aiCaller.ts'));
  const sql = read('supabase/migrations/20270111a_OPS_device_doctor_heal.sql');
  test('heal writes the ai_actions row first, then runs the same executor as a Yes, then stores the outcome', () => {
    const i = doctor.indexOf('async function healOne');
    const body = doctor.slice(i, doctor.indexOf('\n}\n', i));
    const iRow = body.indexOf("from('ai_actions').insert(healRow(p,");
    const iRun = body.indexOf('runDoctorAction(ops, row,');
    const iOut = body.indexOf("from('ai_actions').update({ status: outcome.status");
    assert.ok(iRow > 0 && iRow < iRun && iRun < iOut, 'row, run, outcome');
    assert.match(body, /\.eq\('id', row\.id\)\.eq\('status', 'approved'\)/);
    // a row that cannot be written (20270111a not run) means NO fix: it becomes a suggestion
    assert.match(body, /if \(error \|\| !row\)[\s\S]{0,160}return 'not_started';/);
    assert.match(doctor, /if \(healed === 'not_started'\) toSuggest\.push\(p\)/);
    assert.match(doctor, /const plan = healPlan\(\{ autonomy: level,/);
    assert.match(doctor, /level: levelFor\(levels, venues\[id\]\?\.orgId\)/);
  });
  test('the Status read is venue fenced: every read is on this venue; a POS needs no PIN only here and for Check now', () => {
    const i = doctor.indexOf("if (action === 'status')");
    const st = doctor.slice(i, doctor.indexOf("return json({ error: `unknown action", i));
    assert.match(st, /whoIsAsking\(req, loc, pin, \{ what: 'the Device doctor', levelNeeded: false, posWithoutPin: true \}\)/);
    assert.match(st, /if \(!who\.caller\.allowed\.includes\(loc\)\) return json/);
    const reads = st.match(/ops\.from\('[a-z_]+'\)[^;]*?\.eq\('location_id', loc\)/g) || [];
    const froms = st.match(/ops\.from\('[a-z_]+'\)/g) || [];
    assert.equal(reads.length, froms.length, 'every read filters on this venue');
    assert.doesNotMatch(actions, /posWithoutPin/, 'ai-actions always needs a PIN from a POS');
  });
  test('Check now is limited to once a minute', () => {
    assert.match(doctor, /const wait = checkNowWait\(\(st as any\)\?\.last_run_at, Date\.now\(\)\);\s*if \(wait > 0\) return json\([\s\S]{0,200}wait \}, 429\)/);
  });
  test('the POS arm: a bound, live device of THIS venue; with a PIN it is the PIN holder', () => {
    assert.match(caller, /from\('devices'\)\.select\('id, name'\)\.eq\('device_uid', user\.id\)\.eq\('location_id', loc\)\s*\.in\('status', \['active', 'online'\]\)\.not\('bound_via', 'is', null\)/);
    assert.match(caller, /if \(!opts\.posWithoutPin\) return \{ ok: false, res: json\(\{ error: 'Enter a manager PIN\.' \}, 403\) \};/);
    assert.match(caller, /mayApprove: false, staffId: null, actorId: String\(pos\.id\)/);
    assert.match(caller, /mayApprove: flags\.team_approvals === true, staffId: op\.id/);
  });
  test('POS decide needs the PIN and only reaches the Device doctor\'s items', () => {
    assert.match(actions, /if \(caller\.pos && item\.agent !== DOCTOR_AGENT\) return json/);
    const iFence = actions.indexOf('const allowed = mayDecide(caller, item);');
    const iFlip = actions.indexOf('.update({ ...who, status: flipTo(');
    assert.ok(iFence > 0 && iFence < iFlip);
    assert.match(actions, /caller\.pos \? rows\.filter\(\(i\) => i\.agent === DOCTOR_AGENT\)/);
    const ui = read('src/components/StatusDrawerDeviceDoctor.jsx');
    assert.match(ui, /decideAiAction\(invoke\(\), \{ id: ask\.item\.id, decision: ask\.decision, opsLocationId: loc, pin \}\)/);
    assert.match(ui, /<ManagerPinPrompt /);
    assert.match(read('src/components/StatusDrawer.jsx'), /<Section label="Device doctor">\s*<StatusDrawerDeviceDoctor\/>/);
  });
  test('the switch: owners and admins, their own company, the device_doctor and (5.12.233) morning_brief agents only', () => {
    assert.match(actions, /const mayChangeAgents = caller\.kind === 'office' && \['owner', 'admin', 'super_admin'\]\.includes/);
    assert.match(actions, /if \(!mayChangeAgents\) return json\(\{ error: 'Only an owner or admin can change this\.' \}, 403\)/);
    assert.match(actions, /org_id: caller\.orgId, agent, autonomy: want/);
    assert.match(actions, /if \(agent === DOCTOR_AGENT\) \{\s+if \(!DOCTOR_AUTONOMY\.includes\(want\)\)/);
    assert.match(read('src/backoffice/sections/AIAssistantSection.jsx'), /<DoctorLevelSwitch \/>/);
  });
  test('the SQL: aborts unless 20270110a ran, widens the two checks, idempotent', () => {
    assert.match(sql, /Run 20270110a_OPS_device_doctor\.sql first/);
    assert.match(sql, /to_regclass\('public\.device_doctor_state'\) is null/);
    assert.match(sql, /drop constraint if exists ai_agent_settings_autonomy_check/);
    assert.match(sql, /check \(autonomy in \('off', 'suggest', 'heal'\)\)/);
    assert.match(sql, /drop constraint if exists ai_actions_decided_by_kind_check/);
    assert.match(sql, /decided_by_kind in \('staff_pin', 'office', 'automatic'\)/);
    assert.match(sql, /^begin;$/m);
    assert.match(sql, /^commit;$/m);
    const levels = /check \(autonomy in \(([^)]*)\)\)/.exec(sql)[1].match(/'([^']+)'/g).map((x) => x.slice(1, -1)).sort();
    assert.deepEqual(levels, [...dd.DOCTOR_AUTONOMY].sort());
  });
  test('version and changelog', () => {
    // 5.12.228: the version moves on with each release; 5.12.227 stays in the changelog, under the newer ones.
    // 14 Dec 2026: 5.12.300 and later count too (the pin stopped at 5.12.299).
    assert.match(read('src/lib/version.js'), /'5\.12\.(2(2[7-9]|[3-9]\d)|[3-9]\d\d)'/);
    const cl = read('src/lib/changelog.js');
    assert.ok(cl.indexOf("v: '5.12.227'") < cl.indexOf("v: '5.12.226'"));
    const entry = cl.slice(cl.indexOf("v: '5.12.227'"), cl.indexOf("v: '5.12.226'"));
    assert.doesNotMatch(entry, /[–—]|\btills?\b/i);
    assert.match(entry, /20270111a_OPS_device_doctor_heal\.sql/);
  });
});
