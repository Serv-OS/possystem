// 5.12.226: the Device doctor. Printer moved address (found by its MAC through UniFi), stuck
// tickets, keep the address fixed, network health, an old app on a POS. It only SUGGESTS: every fix
// is an action item a manager or owner says Yes to. Pure rules from
// supabase/functions/_shared/deviceDoctor.js, the screen helpers, and wiring.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as dd from '../../supabase/functions/_shared/deviceDoctor.js';
import { mayDecide, isWriteKind, isManagerApproveKind, approveBody, resultWords, AGENTS, MANAGER_DECIDES_WORDS } from '../../supabase/functions/_shared/aiActions.js';
import { roleFlags } from '../../supabase/functions/_shared/managerAccess.js';
import { toolsFor, TOOL_NAMES } from '../../supabase/functions/_shared/aiAssistantCore.js';
import { printerErrorKind } from './printerErrorWords.js';
import { applyPrinterRow } from './print/printerRegistrySync.js';
import { devicesLine, topicIcon } from './aiActions.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
const LOC = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const J1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const J2 = 'aaaaaaaa-2222-4222-8222-222222222222';
const J3 = 'aaaaaaaa-3333-4333-8333-333333333333';
const NOW = Date.parse('2026-12-07T12:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString();
const MAC = 'AA-BB-CC-00-11-22';
const mac = 'aa:bb:cc:00:11:22';
const UNREACH = 'failed to connect to /10.0.0.104 (port 9100) from /10.0.0.125 (port 45284) after 5000ms: isConnected failed: EHOSTUNREACH (No route to host)';

const kitchen = { id: 'prn-1', location_id: LOC, name: 'Kitchen', connection: 'network', ip: '10.0.0.104', port: 9100, mac };
const downHealth = { printer_id: 'prn-1', status: 'offline', last_success_at: ago(60), last_error_at: ago(5), last_error: UNREACH };
const okHealth = { printer_id: 'prn-1', status: 'online', last_success_at: ago(2), last_error_at: ago(30), last_error: UNREACH };
const job = (id, min, extra = {}) => ({ id, location_id: LOC, printer_id: 'prn-1', job_type: 'kitchen', status: 'failed_permanent', attempts: 11, max_attempts: 11, created_at: ago(min), printed_at: null, dismissed_at: null, error_message: UNREACH, metadata: { tableLabel: '4', orderNo: '123', itemCount: 3 }, ...extra });
const client = (m, ip, extra = {}) => dd.clientOf({ mac: m, ip, is_wired: true, network_id: 'net1', ...extra });
const venue = { id: LOC, name: 'Leeds', timeZone: 'Europe/London' };
const run = (over = {}) => dd.diagnoseVenue({ venue, printers: [kitchen], health: [downHealth], jobs: [], unifi: { clients: null, devices: null }, hasUnifi: true, heartbeats: [], deployed: null, staleSince: {}, pending: [], recent: [], nowMs: NOW, ...over });

describe('addresses and versions', () => {
  test('a MAC in any form becomes lower case with colons; nonsense is null', () => {
    assert.equal(dd.normMac(MAC), mac);
    assert.equal(dd.normMac('aabbcc001122'), mac);
    assert.equal(dd.normMac('00:00:00:00:00:00'), null);
    assert.equal(dd.normMac('ff:ff:ff:ff:ff:ff'), null);
    assert.equal(dd.normMac('aa:bb:cc'), null);
    assert.equal(dd.normMac(null), null);
  });
  test('IPv4 only', () => {
    assert.equal(dd.isIPv4('10.0.0.104'), true);
    assert.equal(dd.isIPv4('10.0.0.0.8'), false);   // a real typo seen in printer_health
    assert.equal(dd.isIPv4('256.1.1.1'), false);
    assert.equal(dd.isIPv4(''), false);
  });
  test('versions compare by number, not text', () => {
    assert.ok(dd.cmpVersion('5.12.226', '5.12.225') > 0);
    assert.ok(dd.cmpVersion('5.12.99', '5.12.100') < 0);
    assert.equal(dd.cmpVersion('5.12.226', '5.12.226'), 0);
  });
  test('the fault words match the POS screen (printerErrorWords.js)', () => {
    for (const t of [UNREACH, 'Connection refused', 'Print timeout: check the printer IP', 'Network is unreachable', 'NWError error 64 - Host is down', 'Printer prn-1 not found in registry', 'no printer ip']) {
      assert.equal(dd.printerFaultKind(t), printerErrorKind(t), t);
    }
  });
});

describe('is the printer down', () => {
  test('an unreachable error since its last print is down', () => {
    assert.deepEqual(dd.printerState({ printer: kitchen, health: downHealth, nowMs: NOW }).state, 'down');
  });
  test('it printed after the error: ok', () => {
    assert.equal(dd.printerState({ printer: kitchen, health: okHealth, nowMs: NOW }).state, 'ok');
  });
  test('an old failure (over 3 hours, nothing since) is history, not a problem now', () => {
    assert.notEqual(dd.printerState({ printer: kitchen, health: { ...downHealth, last_error_at: ago(200) }, nowMs: NOW }).state, 'down');
  });
  test('a POS with no network, or a bad address typed in, is not "the printer moved"', () => {
    assert.notEqual(dd.printerState({ printer: kitchen, health: { ...downHealth, last_error: 'Network is unreachable' }, nowMs: NOW }).state, 'down');
    assert.notEqual(dd.printerState({ printer: kitchen, health: { ...downHealth, last_error: 'Printer prn-1 not found in registry' }, nowMs: NOW }).state, 'down');
  });
  test('tickets that gave up since the last print say it is down even without a health row', () => {
    const stuck = dd.stuckJobs([job(J1, 10)], 'prn-1', NOW);
    assert.equal(dd.printerState({ printer: kitchen, health: null, stuck, nowMs: NOW }).state, 'down');
  });
});

describe('stuck tickets', () => {
  test('failed_permanent or every attempt used, in the last 4 hours, not printed or dismissed', () => {
    const jobs = [
      job(J1, 10), job(J2, 20, { status: 'failed', attempts: 5, max_attempts: 5 }),
      job(J3, 30, { status: 'failed', attempts: 2, max_attempts: 5 }),                 // still retrying
      job('x1', 300), job('x2', 10, { dismissed_at: ago(1) }), job('x3', 10, { printed_at: ago(1) }),
      job('x4', 10, { printer_id: 'prn-2' }),
    ];
    assert.deepEqual(dd.stuckJobs(jobs, 'prn-1', NOW).map((j) => j.id), [J2, J1]);
  });
  test('never a cash drawer kick, a test page, or a ticket already on paper', () => {
    const jobs = [job('d', 10, { job_type: 'cash_drawer' }), job('t', 10, { job_type: 'test' }),
      job('p', 10, { error_message: 'PRINTED but not recorded: the ticket IS on paper. Dismiss this; Retry would print it a second time.' })];
    assert.deepEqual(dd.stuckJobs(jobs, 'prn-1', NOW), []);
  });
  test('each ticket is listed as a manager reads it, on the venue clock', () => {
    assert.equal(dd.jobLine(job(J1, 10), 'Europe/London'), 'Kitchen ticket, table 4, order 123, 3 items, 11:50');
    assert.equal(dd.jobLine(job(J1, 10), 'America/Denver'), 'Kitchen ticket, table 4, order 123, 3 items, 04:50');
  });
});

describe('learning the hardware address', () => {
  const fresh = { ...kitchen, mac: null };
  test('only a network printer with no MAC that printed lately and has not failed since', () => {
    assert.equal(dd.shouldLearnMac({ printer: fresh, health: okHealth, nowMs: NOW }), true);
    assert.equal(dd.shouldLearnMac({ printer: kitchen, health: okHealth, nowMs: NOW }), false, 'already known');
    assert.equal(dd.shouldLearnMac({ printer: fresh, health: downHealth, nowMs: NOW }), false, 'failing: the client at its old address may not be it');
    assert.equal(dd.shouldLearnMac({ printer: fresh, health: { ...okHealth, last_success_at: ago(26 * 60) }, nowMs: NOW }), false, 'too long ago');
    assert.equal(dd.shouldLearnMac({ printer: { ...fresh, connection: 'bluetooth' }, health: okHealth, nowMs: NOW }), false);
  });
  test('learned from the one client at its address, and keeping the address fixed is offered', () => {
    const r = run({ printers: [fresh], health: [okHealth], unifi: { clients: [client(MAC, '10.0.0.104')], devices: null } });
    assert.deepEqual(r.learn, [{ printer_id: 'prn-1', mac, ip: '10.0.0.104' }]);
    const fix = r.proposals.find((p) => p.kind === 'unifi.fixed_ip');
    assert.equal(fix.title, 'Lock the Kitchen printer to 10.0.0.104 so it can never move');
    assert.deepEqual(fix.payload, { printer_id: 'prn-1', printer_name: 'Kitchen printer', mac, ip: '10.0.0.104', network_id: 'net1' });
  });
  test('not when UniFi already keeps it fixed, and never from a guess (two clients at one address)', () => {
    const fixed = run({ printers: [fresh], health: [okHealth], unifi: { clients: [client(MAC, '10.0.0.104', { use_fixedip: true, fixed_ip: '10.0.0.104' })], devices: null } });
    assert.equal(fixed.learn.length, 1);
    assert.equal(fixed.proposals.some((p) => p.kind === 'unifi.fixed_ip'), false);
    const two = run({ printers: [fresh], health: [okHealth], unifi: { clients: [client(MAC, '10.0.0.104'), client('11:22:33:44:55:66', '10.0.0.104')], devices: null } });
    assert.deepEqual(two.learn, []);
  });
});

describe('the printer moved', () => {
  test('UniFi sees its MAC at a new address: suggest the new address', () => {
    const r = run({ unifi: { clients: [client(MAC, '10.0.0.112')], devices: null } });
    const mv = r.proposals.find((p) => p.kind === 'printer.update_ip');
    assert.equal(mv.title, 'Kitchen printer moved from 10.0.0.104 to 10.0.0.112');
    assert.match(mv.why, /Yes updates the POS to the new address/);
    assert.deepEqual(mv.payload, { printer_id: 'prn-1', printer_name: 'Kitchen printer', old_ip: '10.0.0.104', new_ip: '10.0.0.112', mac, network_id: 'net1' });
    assert.equal(mv.target_key, 'prn-1');
    assert.equal(r.proposals.some((p) => p.kind === 'note'), false, 'no "not answering" note as well');
  });
  test('UniFi cannot see it: a note to check power and cable', () => {
    const r = run({ unifi: { clients: [client('11:22:33:44:55:66', '10.0.0.50')], devices: null } });
    assert.deepEqual(r.proposals.map((p) => [p.kind, p.target_key, p.title]), [['note', 'printer:prn-1', 'Kitchen printer is off or not on the network']]);
    assert.match(r.proposals[0].why, /power and its network cable/);
  });
  test('seen at the same address but not printing: switch it off and on', () => {
    const r = run({ unifi: { clients: [client(MAC, '10.0.0.104')], devices: null } });
    assert.equal(r.proposals[0].title, 'Kitchen printer is on the network but not printing');
  });
  test('no UniFi: the plain note; nothing is moved without a MAC', () => {
    const r = run({ hasUnifi: false });
    assert.equal(r.proposals.length, 1);
    assert.equal(r.proposals[0].title, 'Kitchen printer is not answering at 10.0.0.104');
    assert.match(r.proposals[0].why, /Back Office, Printers/);
    const noMac = run({ printers: [{ ...kitchen, mac: null }], unifi: { clients: [client(MAC, '10.0.0.112')], devices: null } });
    assert.equal(noMac.proposals.some((p) => p.kind === 'printer.update_ip'), false);
  });
});

describe('reprint, only once it prints again', () => {
  test('down: no reprint offered (it would fail again)', () => {
    const r = run({ jobs: [job(J1, 10)], unifi: { clients: [client(MAC, '10.0.0.112')], devices: null } });
    assert.equal(r.proposals.some((p) => p.kind === 'print.retry'), false);
  });
  test('printing again: reprint the stuck tickets, listed', () => {
    const r = run({ health: [{ ...okHealth, last_success_at: ago(1) }], jobs: [job(J1, 10), job(J2, 5)] });
    const rp = r.proposals.find((p) => p.kind === 'print.retry');
    assert.equal(rp.title, 'Reprint 2 stuck tickets on the Kitchen printer');
    assert.deepEqual(rp.payload.job_ids, [J1, J2]);
    assert.equal(rp.payload.display.length, 2);
    assert.equal(rp.ttlMs, dd.RETRY_TTL_MS);
  });
});

describe('network and screens', () => {
  test('an access point UniFi lost is a note; one that is fine is not', () => {
    const devices = [dd.netDeviceOf({ mac: '11:11:11:11:11:11', type: 'uap', name: 'Bar AP', state: 0, last_seen: (NOW - 30 * 60000) / 1000 }), dd.netDeviceOf({ mac: '22:22:22:22:22:22', type: 'usw', name: 'Switch', state: 1 })];
    const r = run({ printers: [], health: [], unifi: { clients: [], devices } });
    assert.deepEqual(r.proposals.map((p) => [p.target_key, p.title]), [['netdev:11:11:11:11:11:11', 'Access point Bar AP is offline']]);
    assert.match(r.proposals[0].why, /last seen at 11:30/);
  });
  test('a POS on weak WiFi (matched by its address), wired devices never', () => {
    const hb = { device_id: 'd1', device_name: 'POS 2', last_seen: ago(1), version: '5.12.226', ip_hint: '10.0.0.60' };
    const weak = run({ printers: [], health: [], heartbeats: [hb], unifi: { clients: [dd.clientOf({ mac: '33:33:33:33:33:33', ip: '10.0.0.60', is_wired: false, signal: -80 })], devices: [] } });
    assert.deepEqual(weak.proposals.map((p) => p.title), ['POS 2 has a weak WiFi signal']);
    const wired = run({ printers: [], health: [], heartbeats: [hb], unifi: { clients: [dd.clientOf({ mac: '33:33:33:33:33:33', ip: '10.0.0.60', is_wired: true, signal: -80 })], devices: [] } });
    assert.equal(wired.proposals.length, 0);
  });
  test('an old app: only after UpdateGuard had half an hour to update it, and only for a device on now', () => {
    const hb = { device_id: 'd1', device_name: 'POS 1', last_seen: ago(1), version: '5.12.220' };
    const first = run({ printers: [], health: [], heartbeats: [hb], deployed: '5.12.226' });
    assert.equal(first.proposals.length, 0);
    assert.equal(first.staleSince.d1, new Date(NOW).toISOString());
    const later = run({ printers: [], health: [], heartbeats: [hb], deployed: '5.12.226', staleSince: { d1: ago(31) } });
    assert.equal(later.proposals[0].title, 'POS 1 is on an old version of ServOS (5.12.220)');
    assert.match(later.proposals[0].why, /Close the ServOS app fully and open it again/);
    const off = run({ printers: [], health: [], heartbeats: [{ ...hb, last_seen: ago(60) }], deployed: '5.12.226', staleSince: { d1: ago(90) } });
    assert.equal(off.proposals.length, 0);
    const current = run({ printers: [], health: [], heartbeats: [{ ...hb, version: '5.12.226' }], deployed: '5.12.226' });
    assert.deepEqual(current.staleSince, {});
    const unknown = run({ printers: [], health: [], heartbeats: [hb], deployed: null, staleSince: { d1: ago(20) } });
    assert.deepEqual(unknown.staleSince, { d1: ago(20) }, 'version.json not read: the grace is not reset');
    assert.equal(unknown.proposals.length, 0);
  });
});

describe('never twice, and gone when it clears', () => {
  test('one waiting item per printer and kind: not raised again while it waits', () => {
    const pending = [{ id: 'a1', kind: 'printer.update_ip', target_key: 'prn-1', payload: { printer_id: 'prn-1', new_ip: '10.0.0.112' } }];
    const r = run({ unifi: { clients: [client(MAC, '10.0.0.112')], devices: null }, pending });
    assert.equal(r.proposals.length, 0);
    assert.equal(r.clears.length, 0);
  });
  test('said No: not raised again for 6 hours', () => {
    const recent = [{ kind: 'printer.update_ip', target_key: 'prn-1', status: 'declined', decided_at: ago(60) }];
    assert.equal(run({ unifi: { clients: [client(MAC, '10.0.0.112')], devices: null }, recent }).proposals.length, 0);
    const old = [{ ...recent[0], decided_at: ago(7 * 60) }];
    assert.equal(run({ unifi: { clients: [client(MAC, '10.0.0.112')], devices: null }, recent: old }).proposals.length, 1);
  });
  test('the printer prints again by itself: the waiting move and note close', () => {
    const pending = [
      { id: 'a1', kind: 'printer.update_ip', target_key: 'prn-1', payload: { printer_id: 'prn-1', new_ip: '10.0.0.112' } },
      { id: 'a2', kind: 'note', target_key: 'printer:prn-1', payload: {} },
    ];
    const r = run({ health: [okHealth], pending });
    assert.deepEqual(r.clears.map((c) => c.id), ['a1', 'a2']);
    assert.match(r.clears[0].why, /printing again by itself/);
  });
  test('it moved again: the old suggestion is replaced by the new one', () => {
    const pending = [{ id: 'a1', kind: 'printer.update_ip', target_key: 'prn-1', payload: { printer_id: 'prn-1', new_ip: '10.0.0.112' } }];
    const r = run({ unifi: { clients: [client(MAC, '10.0.0.130')], devices: null }, pending });
    assert.deepEqual(r.clears.map((c) => c.id), ['a1']);
    assert.equal(r.proposals[0].payload.new_ip, '10.0.0.130');
  });
  test('reprint: closes when the tickets were cleared on the POS', () => {
    const pending = [{ id: 'r1', kind: 'print.retry', target_key: 'prn-1', payload: { printer_id: 'prn-1', job_ids: [J1] } }];
    assert.deepEqual(run({ health: [okHealth], jobs: [], pending }).clears.map((c) => c.id), ['r1']);
    assert.deepEqual(run({ health: [okHealth], jobs: [job(J1, 10)], pending }).clears, []);
  });
  test('UniFi not read this time: nothing about the network is cleared on a guess', () => {
    const pending = [{ id: 'n1', kind: 'note', target_key: 'netdev:11:11:11:11:11:11', payload: {} }, { id: 'n2', kind: 'note', target_key: 'wifi:d1', payload: {} }];
    assert.deepEqual(run({ printers: [], health: [], pending }).clears, []);
  });
  test('UniFi is asked only when there is a problem with a known MAC, or the network check is due', () => {
    assert.equal(dd.needsClients({ printers: [kitchen], health: [okHealth], nowMs: NOW }), false);
    assert.equal(dd.needsClients({ printers: [kitchen], health: [downHealth], nowMs: NOW }), true);
    assert.equal(dd.needsClients({ printers: [{ ...kitchen, mac: null }], health: [downHealth], nowMs: NOW }), false);
    assert.equal(dd.needsClients({ printers: [], health: [], netDue: true, nowMs: NOW }), true);
    assert.equal(dd.networkDue(ago(10), NOW), false);
    assert.equal(dd.networkDue(ago(31), NOW), true);
    assert.equal(dd.networkDue(null, NOW), true);
  });
});

describe('on Yes: checked again', () => {
  const pl = dd.doctorPayload('printer.update_ip', { printer_id: 'prn-1', mac: MAC, old_ip: '10.0.0.104', new_ip: '10.0.0.112' });
  const at = (ip) => client(MAC, ip);
  test('a payload that is not well formed runs nothing', () => {
    assert.equal(dd.doctorPayload('printer.update_ip', { printer_id: 'prn-1', mac: 'x', old_ip: '1.1.1.1', new_ip: '1.1.1.2' }), null);
    assert.equal(dd.doctorPayload('printer.update_ip', { printer_id: 'prn-1', mac: MAC, old_ip: '1.1.1.1', new_ip: '1.1.1.1' }), null);
    assert.equal(dd.doctorPayload('print.retry', { printer_id: 'prn-1', job_ids: ['not-a-uuid'] }), null);
    assert.deepEqual(dd.doctorPayload('print.retry', { printer_id: 'prn-1', job_ids: [J1, J1, J2] }), { printer_id: 'prn-1', job_ids: [J1, J2] });
    assert.equal(dd.doctorPayload('timesheet.approve', {}), null);
  });
  test('the move: still at the old address, and UniFi still sees it at the new one', () => {
    assert.deepEqual(dd.checkMove(pl, { printer: kitchen, seen: at('10.0.0.112'), locationId: LOC }), { ok: true });
    assert.equal(dd.checkMove(pl, { printer: { ...kitchen, location_id: OTHER }, seen: at('10.0.0.112'), locationId: LOC }).status, 'expired');
    assert.match(dd.checkMove(pl, { printer: { ...kitchen, ip: '10.0.0.150' }, seen: at('10.0.0.112'), locationId: LOC }).error, /Someone changed its address/);
    assert.match(dd.checkMove(pl, { printer: kitchen, seen: at('10.0.0.130'), locationId: LOC }).error, /not at 10\.0\.0\.112 any more/);
    assert.match(dd.checkMove(pl, { printer: kitchen, seen: null, locationId: LOC }).error, /UniFi cannot see the printer/);
    const flaky = dd.checkMove(pl, { printer: kitchen, seen: null, unifiError: 'UniFi answered 500', locationId: LOC });
    assert.equal(flaky.status, 'failed');
    assert.match(flaky.error, /Nothing was changed/);
    assert.equal(dd.checkMove(pl, { printer: { ...kitchen, mac: '11:22:33:44:55:66' }, seen: at('10.0.0.112'), locationId: LOC }).ok, false);
  });
  test('fixed IP: the classic API body (unverified on real hardware), only while it is still there', () => {
    const fpl = dd.doctorPayload('unifi.fixed_ip', { printer_id: 'prn-1', mac: MAC, ip: '10.0.0.104' });
    const user = { _id: '5f0c9d8e7a6b5c4d3e2f1a0b', use_fixedip: false, fixed_ip: null, network_id: null };
    const ok = dd.checkFixedIp(fpl, { printer: kitchen, user, seen: at('10.0.0.104'), locationId: LOC });
    assert.deepEqual(ok, { ok: true, userId: user._id, body: { _id: user._id, use_fixedip: true, network_id: 'net1', fixed_ip: '10.0.0.104' } });
    assert.equal(dd.checkFixedIp(fpl, { printer: kitchen, user: { ...user, use_fixedip: true, fixed_ip: '10.0.0.104' }, seen: null, locationId: LOC }).status, 'expired');
    assert.equal(dd.checkFixedIp(fpl, { printer: { ...kitchen, ip: '10.0.0.112' }, user, seen: null, locationId: LOC }).ok, false);
    assert.equal(dd.checkFixedIp(fpl, { printer: kitchen, user: null, seen: null, locationId: LOC }).ok, false);
    assert.equal(dd.checkFixedIp(fpl, { printer: kitchen, user, seen: null, locationId: LOC }).ok, false, 'no network id: nothing sent');
    assert.equal(dd.checkFixedIp(fpl, { printer: { ...kitchen, mac: '11:22:33:44:55:66' }, user, seen: at('10.0.0.104'), locationId: LOC }).ok, false, 'another MAC stored');
  });
  test('a reprint goes back to the venue\'s own print path, at the printer\'s address now', () => {
    assert.deepEqual(dd.reprintPatch({ ip: '10.0.0.112', port: 9100 }), {
      status: 'pending', attempts: 0, next_retry_at: null, error_message: null, error: null,
      claimed_by: null, claimed_at: null, claim_expires_at: null, dismissed_at: null, printer_ip: '10.0.0.112', printer_port: 9100,
    });
    // The same fields as the POS Retry button (PrintOrchestrator operatorRetryJob).
    const orch = read('src/sync/PrintOrchestrator.js');
    const retry = orch.slice(orch.indexOf('export async function operatorRetryJob'), orch.indexOf('export async function operatorDismissJob'));
    for (const k of ["status:        'pending'", 'attempts:      0', 'next_retry_at: null', 'claimed_by:    null', 'dismissed_at:  null']) assert.ok(retry.includes(k), k);
  });
});

describe('who may say Yes', () => {
  const manager = { allowed: [LOC], level: 'full', mayApprove: true };
  // levelOf(roleFlags('supervisor')) is 'view' (aiAssistantCore.test.js); approvals off.
  const supervisor = { allowed: [LOC], level: 'view', mayApprove: roleFlags('supervisor').team_approvals === true };
  const staff = { allowed: [LOC], level: 'none', mayApprove: roleFlags('staff').team_approvals === true };
  const officeView = { allowed: [LOC], level: 'view', mayApprove: false };
  for (const kind of dd.DOCTOR_KINDS) {
    test(`${kind}: a manager or owner yes; supervisors, staff and view only logins never`, () => {
      const item = { location_id: LOC, kind };
      assert.equal(isWriteKind(kind), true);
      assert.equal(isManagerApproveKind(kind), false, 'never through manager-approve');
      assert.equal(approveBody({ ...item, payload: { printer_id: 'prn-1' } }), null);
      assert.deepEqual(mayDecide(manager, item), { ok: true });
      assert.equal(mayDecide(supervisor, item).error, MANAGER_DECIDES_WORDS);
      assert.equal(mayDecide(staff, item).ok, false);
      assert.equal(mayDecide(officeView, item).ok, false);
      assert.equal(mayDecide(manager, { ...item, location_id: OTHER }).ok, false);
    });
  }
  test('a doctor note anyone who sees it may clear', () => {
    assert.equal(mayDecide(supervisor, { location_id: LOC, kind: 'note' }).ok, true);
  });
  test('the words after Yes', () => {
    assert.equal(resultWords({ kind: 'printer.update_ip', status: 'done', result: { new_ip: '10.0.0.112' } }), 'Done: the POS now prints to 10.0.0.112.');
    assert.equal(resultWords({ kind: 'print.retry', status: 'done', result: { reprinted: 3 } }), 'Done: 3 tickets sent to print again.');
    assert.equal(resultWords({ kind: 'unifi.fixed_ip', status: 'done', result: { ip: '10.0.0.104' } }), 'Done: UniFi keeps it at 10.0.0.104.');
    assert.ok(AGENTS.includes('device_doctor'));
  });
});

describe('the screens', () => {
  test('a new printer address reaches the POS list: address and port only, own venue only', () => {
    const list = [{ id: 'prn-1', name: 'Kitchen', address: '10.0.0.104', port: 9100, roles: ['kitchen'] }, { id: 'prn-2', address: '10.0.0.9' }];
    const next = applyPrinterRow(list, { id: 'prn-1', location_id: LOC, ip: '10.0.0.112', port: 9100 }, LOC);
    assert.deepEqual(next[0], { id: 'prn-1', name: 'Kitchen', address: '10.0.0.112', port: 9100, roles: ['kitchen'] });
    assert.equal(next[1], list[1]);
    assert.equal(applyPrinterRow(list, { id: 'prn-1', location_id: OTHER, ip: '10.0.0.112' }, LOC), null);
    assert.equal(applyPrinterRow(list, { id: 'prn-1', location_id: LOC, ip: '10.0.0.104', port: 9100 }, LOC), null, 'no change');
    assert.equal(applyPrinterRow(list, { id: 'prn-9', location_id: LOC, ip: '10.0.0.5' }, LOC), null, 'never adds one');
    assert.equal(applyPrinterRow(list, { id: 'prn-1', location_id: LOC, ip: '' }, LOC), null, 'never blanks the address');
  });
  test('the Devices line and the icons', () => {
    assert.deepEqual(devicesLine({ summary: { printers: 2, printers_ok: 2 } }), { tone: 'ok', text: '2 printers OK' });
    assert.deepEqual(devicesLine({ summary: { printers: 2, printers_down: 1, stuck_tickets: 3 } }), { tone: 'warn', text: '1 printer not answering, 3 stuck tickets' });
    assert.equal(devicesLine(null), null);
    assert.equal(topicIcon('printer'), 'print');
    assert.equal(topicIcon('network'), 'signal');
    assert.equal(topicIcon(null), null);
    assert.equal(dd.topicOf({ kind: 'note', agent: 'device_doctor', target_key: 'app:d1' }), 'device');
    assert.equal(dd.topicOf({ kind: 'note', agent: 'morning_brief', target_key: null }), null);
  });
  test('every word a person reads: UK English, no dashes, never "till"', () => {
    const r = run({ jobs: [job(J1, 10)], unifi: { clients: [client(MAC, '10.0.0.112')], devices: [dd.netDeviceOf({ mac: '11:11:11:11:11:11', type: 'uap', name: 'AP', state: 0 })] } });
    const words = [...r.proposals.map((p) => `${p.title} ${p.why}`), dd.fixedIpProposal(kitchen, MAC, '10.0.0.1').why].join(' ');
    assert.doesNotMatch(words, /[–—]|\btills?\b/i);
    for (const p of ['supabase/functions/_shared/deviceDoctor.js', 'supabase/functions/_shared/deviceDoctorExec.ts', 'src/lib/print/printerRegistrySync.js']) {
      const quoted = (read(p).match(/'[^'\n]*'|`[^`\n]*`/g) || []).join(' ');
      assert.doesNotMatch(quoted, /[–—]/, p);
      assert.doesNotMatch(quoted, /\btills?\b/i, p);
    }
    const ui = read('src/surfaces/shared/AiActionItems.jsx');
    assert.doesNotMatch(ui, /\p{Extended_Pictographic}/u);
    assert.match(ui, /topicIcon\(it\.topic\)/);
  });
});

describe('the assistant can read device health', () => {
  test('get_device_health is a tool for full and view, read only and venue fenced', () => {
    assert.ok(TOOL_NAMES.includes('get_device_health'));
    assert.ok(toolsFor(roleFlags('supervisor')).some((t) => t.name === 'get_device_health'));
    const fn = read('supabase/functions/ai-assistant/index.ts');
    const block = fn.slice(fn.indexOf("case 'get_device_health'"), fn.indexOf('default:', fn.indexOf("case 'get_device_health'")));
    assert.match(block, /pickVenues\(input\?\.venue, caller\.allowed/);
    const reader = fn.slice(fn.indexOf('async function deviceHealthFor'), fn.indexOf('// ── the tools'));
    assert.doesNotMatch(code(reader), /\.(update|insert|upsert|delete)\(/);
    assert.match(reader, /\.eq\('location_id', id\)/);
  });
  test('the read in plain words', () => {
    const h = dd.deviceHealth({ printers: [kitchen], health: [downHealth], jobs: [job(J1, 10)], heartbeats: [{ device_id: 'd1', device_name: 'POS 1', last_seen: ago(1), version: '5.12.220' }, { device_id: 'd2', device_name: 'KDS', last_seen: ago(1), version: '5.12.226' }], nowMs: NOW });
    assert.equal(h.printers[0].status, 'not answering');
    assert.equal(h.printers[0].stuck_tickets, 1);
    assert.equal(h.devices[0].behind, true);
    assert.equal(h.devices[1].behind, false);
  });
});

describe('wiring', () => {
  const doctor = read('supabase/functions/ai-device-doctor/index.ts');
  const exec = read('supabase/functions/_shared/deviceDoctorExec.ts');
  const actions = read('supabase/functions/ai-actions/index.ts');
  const sql = read('supabase/migrations/20270110a_OPS_device_doctor.sql');
  test('the doctor never writes a printer, a ticket or UniFi itself: its one self heal (5.12.227) goes through the executor', () => {
    const c = code(doctor);
    assert.doesNotMatch(c, /from\('(printers|print_jobs|wifi_unifi_bindings)'\)\.(update|insert|upsert|delete)/);
    assert.doesNotMatch(c, /\.put\(|rest\/user|manager-approve/);
    // 5.12.227: runDoctorAction only inside healOne, only for what healPlan says it is sure of
    assert.equal((c.match(/runDoctorAction\(/g) || []).length, 1);
    assert.match(c, /async function healOne[\s\S]*?runDoctorAction\(ops, row,/);
    assert.doesNotMatch(c, /anthropic/i, 'no AI model: costs nothing');
    // what it does write: its own notes, its learned MACs, and its own suggestions (closing its own when they clear)
    assert.match(c, /from\('device_doctor_printers'\)\.upsert/);
    assert.match(c, /from\('ai_actions'\)\.insert\(\{[\s\S]{0,80}agent: DOCTOR_AGENT/);
    assert.match(c, /from\('ai_actions'\)\.update\(\{ status: 'expired'[\s\S]{0,200}\.eq\('status', 'pending'\)/);
    assert.doesNotMatch(c, /\.delete\(\)/);
  });
  test('the cron is fenced by its own vault key; a manual run needs a manager or owner', () => {
    assert.match(doctor, /ops\.rpc\('ai_device_doctor_cron_ok', \{ p_key: key \}\)/);
    assert.match(doctor, /isServiceRoleBearer\(req\.headers\.get\('Authorization'\), SERVICE_ROLE\)/);
    assert.match(doctor, /if \(!who\.caller\.mayApprove && !who\.caller\.pos\) return json/);
    assert.match(doctor, /aiCallerTools\(\{ ops, platform, serviceRole: SERVICE_ROLE \}\)/);
    assert.match(doctor, /l\.is_demo !== true/);
    assert.match(doctor, /eq\('agent', DOCTOR_AGENT\)/);
  });
  test('ai-actions: a doctor Yes runs the executor after the fence and the flip, never manager-approve', () => {
    const iFence = actions.indexOf('const allowed = mayDecide(caller, item);');
    const iFlip = actions.indexOf('// THE FLIP');
    const iRun = actions.indexOf('runDoctorAction(ops, flipped');
    assert.ok(iFence > 0 && iFence < iFlip && iFlip < iRun, 'fence, then flip, then run');
    assert.match(actions, /const mb = runs && !doctor \? approveBody\(item\) : null;/);
    assert.doesNotMatch(code(exec), /manager-approve|SERVICE_ROLE|Deno\.env/);
  });
  test('the executor writes only from the state it checked again', () => {
    const c = code(exec);
    assert.match(c, /\.update\(\{ ip: pl\.new_ip, updated_at: nowIso \}\)\s*\.eq\('id', pl\.printer_id\)\.eq\('location_id', loc\)\.eq\('ip', pl\.old_ip\)/);
    assert.match(c, /checkMove\(pl,/);
    assert.match(c, /checkFixedIp\(pl,/);
    assert.match(c, /update\(reprintPatch\(printer\)\)\s*\.eq\('location_id', loc\)\.eq\('printer_id', pl\.printer_id\)\.in\('id', still\)\s*\.in\('status', \['failed_permanent', 'failed'\]\)\.is\('dismissed_at', null\)\.is\('printed_at', null\)/);
    assert.match(c, /stuckJobs\(rows \?\? \[\], pl\.printer_id, Date\.now\(\)\)/);
    // follow ups are suggestions (pending items), never run
    assert.match(c, /status: 'pending', expires_at: expiresAt\(p\)/);
  });
  test('UniFi: the classic API through the connector, with retries and timeouts; the key never logged', () => {
    const u = read('supabase/functions/_shared/unifiClassic.ts');
    assert.match(u, /'X-API-KEY': apiKey/);
    assert.match(u, /AbortSignal\.timeout\(CALL_TIMEOUT_MS\)/);
    assert.match(u, /const TRIES = 3;/);
    assert.doesNotMatch(code(u), /console\.[a-z]+\([^)]*apiKey/);
    assert.equal(dd.classicRoot('https://api.ui.com/v1/connector/consoles/abc'), 'https://api.ui.com/v1/connector/consoles/abc/proxy/network/api');
    assert.equal(dd.classicRoot('http://192.168.1.1'), null);
    assert.equal(dd.unifiPath('default', 'stat/sta', MAC), '/s/default/stat/sta/aa:bb:cc:00:11:22');
    assert.equal(dd.unifiPath('default', 'stat/sta', '../x'), null);
    assert.equal(dd.siteOf({ site_id: '../../x' }), 'default');
    assert.deepEqual(dd.readUnifiReply(200, '{"meta":{"rc":"ok"},"data":[{"a":1}]}'), { ok: true, data: [{ a: 1 }] });
    assert.equal(dd.readUnifiReply(500, 'failed to proxy request').ok, false);
    assert.equal(dd.isRetryableStatus(500), true);
    assert.equal(dd.isRetryableStatus(401), false);
  });
  test('the SQL: needs 20270109a, the new kinds, private tables, the same cron and vault pattern', () => {
    assert.match(sql, /Run 20270109a_OPS_ai_actions\.sql first/);
    assert.match(sql, /check \(kind in \('timesheet\.approve', 'timeoff\.decide', 'po\.raise', 'note', 'printer\.update_ip', 'print\.retry', 'unifi\.fixed_ip'\)\)/);
    for (const t of ['device_doctor_printers', 'device_doctor_state']) {
      assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security`));
      assert.match(sql, new RegExp(`revoke all on public\\.${t} from anon, authenticated`));
    }
    assert.doesNotMatch(sql, /create policy/i);
    assert.match(sql, /'ai_device_doctor_cron_key'/);
    assert.match(sql, /cron\.schedule\('ai-device-doctor', '\*\/10 \* \* \* \*', 'select public\.ai_device_doctor_send\(\);'\)/);
    assert.match(sql, /'x-cron-key', k/);
    assert.match(sql, /functions\/v1\/ai-device-doctor/);
    assert.match(sql, /revoke all on function public\.ai_device_doctor_send\(\) from public, anon, authenticated, service_role/);
    // the kinds in SQL are exactly the kinds in code
    const kinds = /check \(kind in \(([^)]*)\)\)/.exec(sql)[1].match(/'([^']+)'/g).map((x) => x.slice(1, -1)).sort();
    assert.deepEqual(kinds, ['note', ...dd.DOCTOR_KINDS, 'timesheet.approve', 'timeoff.decide', 'po.raise'].sort());
  });
  test('the POS listens for a printer\'s new address', () => {
    const rt = read('src/lib/realtime.js');
    assert.match(rt, /table: 'printers', filter: `location_id=eq\.\$\{locationId\}`/);
    assert.match(rt, /applyPrinterRow\(list, row, locationId\)/);
    assert.match(rt, /channels\.push\(printersChannel\)/);
  });
  test('version and changelog', () => {
    const cl = read('src/lib/changelog.js');
    const entry = cl.slice(cl.indexOf("v: '5.12.226'"), cl.indexOf("v: '5.12.225'"));
    assert.ok(entry.length > 200);
    assert.doesNotMatch(entry, /[–—]|\btills?\b/i);
    assert.match(entry, /20270110a_OPS_device_doctor\.sql/);
  });
});
