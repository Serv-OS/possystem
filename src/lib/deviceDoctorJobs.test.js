// 5.12.358: the Device doctor reads whether a printer prints from the print jobs (printer_health is
// not written by the Sunmi print path, so a busy printer looked as if it never printed and its
// hardware address was never learned), looks in UniFi's history for a printer that went away before
// its address was learned, and the watchdog says which prints failed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as dd from '../../supabase/functions/_shared/deviceDoctor.js';
import { evaluate } from '../../scripts/watchdog/checks.mjs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const LOC = '11111111-1111-4111-8111-111111111111';
const NOW = Date.parse('2027-01-02T16:00:00Z');
const iso = (msAgo) => new Date(NOW - msAgo).toISOString();
const MIN = 60000; const HOUR = 60 * MIN; const DAY = 24 * HOUR;
const printer = (over = {}) => ({ id: 'prn-1', location_id: LOC, name: 'POS', connection: 'network', ip: '192.168.0.50', port: 9100, mac: null, ...over });
const PMAC = 'aa:bb:cc:00:00:01';

// ── health from the print jobs ────────────────────────────────────────────────

test('a printer that prints through the POS counts as working even when printer_health never said so', () => {
  const p = printer();
  const health = dd.healthWithJobs({
    printers: [p], health: [],
    lastJobs: { 'prn-1': { done: { printer_ip: p.ip, processed_at: iso(5 * MIN) }, failed: null } },
  });
  assert.equal(health.length, 1);
  assert.equal(health[0].status, 'online');
  assert.equal(health[0].last_success_at, iso(5 * MIN));
  assert.equal(dd.shouldLearnMac({ printer: p, health: health[0], nowMs: NOW }), true);
  assert.equal(dd.printerState({ printer: p, health: health[0], nowMs: NOW }).state, 'ok');
});

test('a stale health row is overtaken by newer jobs, both ways', () => {
  const p = printer();
  const stale = { printer_id: 'prn-1', location_id: LOC, status: 'online', last_success_at: iso(20 * DAY), last_error_at: null, last_error: null };
  const [h] = dd.healthWithJobs({
    printers: [p], health: [stale],
    lastJobs: { 'prn-1': { done: { printer_ip: p.ip, processed_at: iso(3 * HOUR) }, failed: { printer_ip: p.ip, processed_at: iso(2 * MIN), error_message: 'failed to connect: EHOSTUNREACH (No route to host)' } } },
  });
  assert.equal(h.status, 'offline');
  assert.equal(h.last_success_at, iso(3 * HOUR));
  assert.equal(h.last_error_at, iso(2 * MIN));
  assert.match(h.last_error, /EHOSTUNREACH/);
  assert.equal(dd.printerState({ printer: p, health: h, nowMs: NOW }).state, 'down');
  assert.equal(dd.shouldLearnMac({ printer: p, health: h, nowMs: NOW }), false, 'never learn from a printer failing now');
});

test('jobs sent to another address say nothing about the address the printer has now', () => {
  const p = printer();
  const [h] = dd.healthWithJobs({
    printers: [p], health: [],
    lastJobs: { 'prn-1': { done: { printer_ip: '192.168.0.99', processed_at: iso(5 * MIN) }, failed: null } },
  });
  assert.equal(h, undefined, 'no row: nothing is known about the current address');
});

test('a newer health success is kept over an older job failure', () => {
  const p = printer();
  const [h] = dd.healthWithJobs({
    printers: [p],
    health: [{ printer_id: 'prn-1', location_id: LOC, status: 'online', last_success_at: iso(1 * MIN), last_error_at: null, last_error: null }],
    lastJobs: { 'prn-1': { done: null, failed: { printer_ip: p.ip, processed_at: iso(10 * MIN), error_message: 'timeout' } } },
  });
  assert.equal(h.status, 'online');
  assert.equal(h.last_error_at, iso(10 * MIN));
});

test('health rows for printers no longer listed pass through untouched', () => {
  const orphan = { printer_id: 'prn-gone', location_id: LOC, status: 'offline' };
  const out = dd.healthWithJobs({ printers: [], health: [orphan], lastJobs: {} });
  assert.deepEqual(out, [orphan]);
});

// ── UniFi history: the printer that went away before it was learned ────────────

const lastDoneMs = NOW - 9 * DAY;
const known = (over = {}) => ({ mac: PMAC, last_ip: '192.168.0.50', last_seen_ms: lastDoneMs + 3 * HOUR, name: '', ...over });
const client = (over = {}) => ({ mac: PMAC, ip: '192.168.0.61', wired: false, network_id: 'net1', use_fixedip: false, fixed_ip: null, ...over });

test('found at a new address: a move is suggested, never healed by itself', () => {
  const p = printer();
  const f = dd.historyFinding({ printer: p, lastDoneMs, known: [known()], clients: [client()], printers: [p] });
  assert.equal(f.kind, 'move');
  assert.equal(f.proposal.kind, 'printer.update_ip');
  assert.equal(f.proposal.payload.old_ip, '192.168.0.50');
  assert.equal(f.proposal.payload.new_ip, '192.168.0.61');
  assert.equal(f.proposal.payload.mac, PMAC);
  assert.ok(dd.doctorPayload('printer.update_ip', f.proposal.payload), 'the executor can read it');
  // sureMove needs a LEARNED address: a history match always waits for a Yes.
  const state = { state: 'down', fault: 'unreachable' };
  assert.equal(dd.sureMove({ proposal: f.proposal, printer: p, state, clients: [client()], printers: [p], nowMs: NOW }).sure, false);
  const plan = dd.healPlan({ autonomy: 'heal', proposals: [f.proposal], printers: [p], states: { 'prn-1': state }, clients: [client()], nowMs: NOW });
  assert.equal(plan.heal.length, 0);
  assert.equal(plan.suggest.length, 1);
  // At Yes the executor checks it again (no learned address is fine; the new address must still hold).
  assert.deepEqual(dd.checkMove(dd.doctorPayload('printer.update_ip', f.proposal.payload), { printer: p, seen: client(), locationId: LOC }), { ok: true });
});

test('not connected now: says the printer is off or off the network, with when UniFi last saw it', () => {
  const p = printer();
  const f = dd.historyFinding({ printer: p, lastDoneMs, known: [known()], clients: [], printers: [p] });
  assert.equal(f.kind, 'gone');
  assert.match(f.note.title, /off or not on the network/);
  assert.match(f.note.why, /UniFi last saw it at/);
});

test('two devices had the address after the last print: no guess', () => {
  const p = printer();
  const other = known({ mac: 'aa:bb:cc:00:00:02', last_seen_ms: NOW - 1 * HOUR });
  assert.equal(dd.historyFinding({ printer: p, lastDoneMs, known: [known(), other], clients: [client()], printers: [p] }), null);
});

test('a device that had the address only BEFORE the last print is not the printer', () => {
  const p = printer();
  const old = known({ last_seen_ms: lastDoneMs - 2 * HOUR });
  assert.equal(dd.historyFinding({ printer: p, lastDoneMs, known: [old], clients: [client()], printers: [p] }), null);
});

test('no move when the new address is shared, is another printer\'s, or the device is at two addresses', () => {
  const p = printer();
  const p2 = printer({ id: 'prn-2', ip: '192.168.0.61' });
  assert.equal(dd.historyFinding({ printer: p, lastDoneMs, known: [known()], clients: [client(), client({ mac: 'aa:bb:cc:00:00:09' })], printers: [p] }), null);
  assert.equal(dd.historyFinding({ printer: p, lastDoneMs, known: [known()], clients: [client()], printers: [p, p2] }), null);
  assert.equal(dd.historyFinding({ printer: p, lastDoneMs, known: [known()], clients: [client(), client({ ip: '192.168.0.62' })], printers: [p] }), null);
});

test('history is not used for a printer with a learned address, or without a last print', () => {
  assert.equal(dd.historyFinding({ printer: printer({ mac: PMAC }), lastDoneMs, known: [known()], clients: [client()] }), null);
  assert.equal(dd.historyFinding({ printer: printer(), lastDoneMs: null, known: [known()], clients: [client()] }), null);
  assert.equal(dd.historyFinding({ printer: printer(), lastDoneMs, known: null, clients: [client()] }), null);
});

test('history is read only for a down printer with no learned address that printed before', () => {
  const p = printer();
  assert.equal(dd.needsHistory({ printers: [p], states: { 'prn-1': { state: 'down' } }, lastDone: { 'prn-1': lastDoneMs } }), true);
  assert.equal(dd.needsHistory({ printers: [p], states: { 'prn-1': { state: 'ok' } }, lastDone: { 'prn-1': lastDoneMs } }), false);
  assert.equal(dd.needsHistory({ printers: [printer({ mac: PMAC })], states: { 'prn-1': { state: 'down' } }, lastDone: { 'prn-1': lastDoneMs } }), false);
  assert.equal(dd.needsHistory({ printers: [p], states: { 'prn-1': { state: 'down' } }, lastDone: {} }), false);
});

test('knownClientOf reads UniFi seconds and drops junk', () => {
  assert.deepEqual(dd.knownClientOf({ mac: 'AA-BB-CC-00-00-01', last_ip: '10.0.0.5', last_seen: 1797000000, hostname: 'printer' }),
    { mac: PMAC, last_ip: '10.0.0.5', last_seen_ms: 1797000000000, name: 'printer' });
  assert.equal(dd.knownClientOf({ mac: 'nope' }), null);
  assert.equal(dd.knownClientOf({ mac: PMAC, last_ip: 'x' }).last_ip, null);
});

test('the venue diagnosis uses history in place of the "not learned" note', () => {
  const p = printer();
  const health = [{ printer_id: 'prn-1', location_id: LOC, status: 'offline', last_success_at: new Date(lastDoneMs).toISOString(), last_error_at: iso(5 * MIN), last_error: 'EHOSTUNREACH (No route to host)' }];
  const base = { venue: { id: LOC, name: 'Corner Cafe' }, printers: [p], health, jobs: [], hasUnifi: true, nowMs: NOW };
  const moved = dd.diagnoseVenue({ ...base, unifi: { clients: [client()], devices: null }, history: { known: [known()], lastDone: { 'prn-1': lastDoneMs } } });
  assert.ok(moved.proposals.some((x) => x.kind === 'printer.update_ip' && x.payload.new_ip === '192.168.0.61'));
  assert.ok(!moved.proposals.some((x) => x.kind === 'note' && x.target_key === 'printer:prn-1'));
  const none = dd.diagnoseVenue({ ...base, unifi: { clients: [client()], devices: null }, history: { known: null, lastDone: {} } });
  assert.ok(none.proposals.some((x) => x.kind === 'note' && /not learned its hardware address/.test(x.why)));
});

// ── wiring ─────────────────────────────────────────────────────────────────────

test('the cron and the POS Status view both fold the print jobs into health', () => {
  const src = read('supabase/functions/ai-device-doctor/index.ts');
  assert.equal((src.match(/healthWithJobs\(/g) || []).length >= 2, true);
  assert.match(src, /readKnownHistory\(api\)/);
  assert.match(src, /needsHistory\(/);
  assert.match(read('supabase/functions/_shared/unifiClassic.ts'), /stat\/alluser\?type=all&conn=all&within=/);
});

// ── the watchdog says which prints failed ─────────────────────────────────────

test('receipts and drawer kicks are not called kitchen tickets', () => {
  const [f] = evaluate({ reachable: true, ticketsLost: [{ venue: 'Corner Cafe', count: 5, kitchen: 0 }] });
  assert.match(f.body, /5 prints gave up at Corner Cafe/);
  assert.match(f.body, /receipts or cash drawer opens, not kitchen tickets/);
  assert.doesNotMatch(f.body, /kitchen has not seen/);
});

test('kitchen tickets are named, alone or in a mix', () => {
  const [all] = evaluate({ reachable: true, ticketsLost: [{ venue: 'Corner Cafe', count: 2, kitchen: 2 }] });
  assert.match(all.body, /2 kitchen tickets gave up/);
  const [mix] = evaluate({ reachable: true, ticketsLost: [{ venue: 'Corner Cafe', count: 5, kitchen: 1 }] });
  assert.match(mix.body, /1 of them was a kitchen ticket the kitchen has not seen/);
});

test('an older watchdog-status without a kitchen count keeps the old words; the issue key does not change', () => {
  const [f] = evaluate({ reachable: true, ticketsLost: [{ venue: 'Corner Cafe', count: 2 }] });
  assert.match(f.body, /kitchen has not seen those orders/);
  assert.equal(f.key, 'ticket_lost:Corner Cafe');
  assert.match(read('supabase/functions/watchdog-status/index.ts'), /select\('location_id, job_type'\)/);
});

// ── review fixes ──────────────────────────────────────────────────────────────

test('a Yes on a history move does not store the address or pin it in UniFi', () => {
  const p = printer();
  const f = dd.historyFinding({ printer: p, lastDoneMs, known: [known()], clients: [client()], printers: [p] });
  assert.equal(f.proposal.payload.from_history, true);
  assert.equal(dd.doctorPayload('printer.update_ip', f.proposal.payload).from_history, true);
  assert.equal(dd.doctorPayload('printer.update_ip', { ...f.proposal.payload, from_history: undefined }).from_history, undefined);
  const exec = read('supabase/functions/_shared/deviceDoctorExec.ts');
  assert.match(exec, /if \(!pl\.from_history\) \{\s*await ops\.from\('device_doctor_printers'\)\.upsert/);
  assert.match(exec, /api && !pl\.from_history && await suggest\(ops, item, fixedIpProposal/);
});

test('guests in UniFi history are never candidates', () => {
  assert.equal(dd.knownClientOf({ mac: PMAC, last_ip: '192.168.0.50', last_seen: 1797000000, is_guest: true }), null);
});

test('the last good print only counts at the address the printer has now', () => {
  const p = printer();
  assert.deepEqual(dd.lastDoneAtAddress({ printers: [p], lastJobs: { 'prn-1': { done: { printer_ip: '192.168.0.99', processed_at: iso(HOUR) } } } }), {});
  assert.deepEqual(dd.lastDoneAtAddress({ printers: [p], lastJobs: { 'prn-1': { done: { printer_ip: p.ip, processed_at: iso(HOUR) } } } }), { 'prn-1': NOW - HOUR });
});

test('a success read from the print jobs must be recent before an address is learned', () => {
  const p = printer();
  const [recent] = dd.healthWithJobs({ printers: [p], health: [], lastJobs: { 'prn-1': { done: { printer_ip: p.ip, processed_at: iso(20 * MIN) } } } });
  assert.equal(recent.success_from_jobs, true);
  assert.equal(dd.shouldLearnMac({ printer: p, health: recent, nowMs: NOW }), true);
  const [overnight] = dd.healthWithJobs({ printers: [p], health: [], lastJobs: { 'prn-1': { done: { printer_ip: p.ip, processed_at: iso(8 * HOUR) } } } });
  assert.equal(dd.shouldLearnMac({ printer: p, health: overnight, nowMs: NOW }), false);
});

test('only prints that gave up count as failures; printed rows count as prints', () => {
  const src = read('supabase/functions/ai-device-doctor/index.ts');
  assert.match(src, /\.in\('status', \['done', 'printed'\]\)/);
  assert.match(src, /\.eq\('status', 'failed_permanent'\)\s*\.gte\('created_at', new Date\(nowMs - FAILED_LOOKBACK_MS\)/);
});
