// Keeping the Xero link healthy as companies are added (17 Dec 2026). See _shared/xeroWatch.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { steadyNumber, gapScanDue, madeByThisSignIn, unusedConnections, MOST_REMOVED, organisationsConnected, connectionLimit, connectionLimitWarning, placesLine, xeroNotArriving } from '../../../supabase/functions/_shared/xeroWatch.js';
import { removeConnection, appConnectionsToken } from '../../../supabase/functions/_shared/xero.ts';
import { evaluate, SIGNALS } from '../../../scripts/watchdog/checks.mjs';

const read = (p) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-17T16:00:00Z');
const ago = (min) => new Date(NOW - min * 60000).toISOString().replace('Z', '');   // Xero sends no zone
const conn = (id, tenantId, min, authEventId = 'EV1') => ({ id, tenantId, authEventId, createdDateUtc: ago(min) });

test('missed days are looked for twice a day at each site, 12 hours apart, and not all at once', () => {
  const ids = Array.from({ length: 60 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  const perHour = new Array(24).fill(0);
  for (const id of ids) {
    const due = Array.from({ length: 24 }, (_, h) => h).filter((h) => gapScanDue(id, Date.UTC(2026, 11, 17, h, 10)));
    assert.equal(due.length, 2, id); assert.equal(due[1] - due[0], 12);
    for (const h of due) perHour[h]++;
  }
  assert.ok(Math.max(...perHour) <= 14, `spread out: ${perHour}`);
  assert.equal(steadyNumber('a'), steadyNumber('a')); assert.notEqual(steadyNumber('a'), steadyNumber('b'));
});

test('a sign in that came to nothing takes off only what it made itself', () => {
  const conns = [conn('new', 'T-new', 2), conn('used', 'T-used', 2), conn('old', 'T-old', 600), conn('other', 'T-other', 2, 'EV2'), { id: 'x', tenantId: 'T-x', authEventId: 'EV1' }];
  const ids = (o) => madeByThisSignIn(conns, { authEventId: 'ev1', usedTenantIds: ['t-USED'], nowMs: NOW, ...o }).map((c) => c.id);
  assert.deepEqual(ids(), ['new']);
  assert.deepEqual(ids({ usedTenantIds: null }), [], 'the sites could not be read: nothing is removed');
  assert.deepEqual(ids({ authEventId: null }), []);
  assert.deepEqual(madeByThisSignIn(null, { authEventId: 'e', usedTenantIds: [] }), []);
});

test('the daily tidy: unused for two days, never on a failed read, never many at once', () => {
  const conns = [conn('a', 'T1', 60 * 24 * 9), conn('b', 'T2', 60 * 24 * 9), conn('c', 'T3', 60 * 5), { id: 'd', tenantId: 'T4' }];
  assert.deepEqual(unusedConnections(conns, ['T1', 'T9'], NOW).remove.map((c) => c.id), ['b']);
  for (const none of [null, undefined, []]) assert.deepEqual(unusedConnections(conns, none, NOW), { remove: [], tooMany: 0 });
  const many = Array.from({ length: MOST_REMOVED + 1 }, (_, i) => conn(`m${i}`, `M${i}`, 99999));
  assert.deepEqual(unusedConnections(many, ['T1', 'T2', 'T3', 'T4', 'T5'], NOW), { remove: [], tooMany: MOST_REMOVED + 1 });
  assert.deepEqual(unusedConnections([conn('b', 'T2', 99999)], ['T1'], NOW), { remove: [], tooMany: 1 }, 'as many unused as used: a person looks');
});

test('the places left: two people at one company use one, and the warning comes before they are gone', () => {
  assert.equal(organisationsConnected(['a', 'A', 'b', null]), 2);
  for (const bad of [undefined, '', 'x', 0, -3]) assert.equal(connectionLimit(bad), 5);
  assert.equal(connectionLimit('50'), 50);
  assert.equal(connectionLimitWarning(3, 5), null);
  assert.match(connectionLimitWarning(4, 5), /^4 of 5 places are used, so one more company can connect$/);
  assert.match(connectionLimitWarning(5, 5), /^All 5 places are used/);
  assert.equal(connectionLimitWarning(44, 50), null);
  assert.match(connectionLimitWarning(45, 50), /5 more companies can connect/);
});

test('the places line reads what Xero itself said, and says when nobody has counted', () => {
  const row = (o) => ({ used: 3, plan_limit: 5, too_many: 0, checked_at: new Date(NOW - 3600000).toISOString(), ...o });
  assert.equal(placesLine(row(), 5, 5, NOW), null, 'our own count is not used when Xero has answered');
  assert.match(placesLine(row({ used: 5 }), 4, 5, NOW), /^All 5 places/, 'a connection no site uses fills a place too');
  assert.match(placesLine(null, 4, 5, NOW), /^4 of 5/);
  assert.match(placesLine(row({ checked_at: new Date(NOW - 40 * 3600000).toISOString() }), 1, 5, NOW), /40 hours ago/);
  assert.match(placesLine(row({ checked_at: null }), 1, 5, NOW), /unknown time/);
  assert.match(placesLine(row({ too_many: 4 }), 1, 5, NOW), /^4 companies are connected to Xero and no site uses them/);
});

test('sales not arriving: two failed days, or silence, but never days before a site began', () => {
  const r = (location_id, ref_date, status = 'error') => ({ location_id, ref_date, status });
  const site = (locationId, o = {}) => ({ locationId, connectedAt: '2026-10-01T00:00:00Z', startDate: null, ...o });
  const rows = [r('A', '2026-12-15'), r('A', '2026-12-16'), r('B', '2026-12-16'), r('B', '2026-12-15', 'ok'), r('C', '2026-12-16', 'ok'), r('C', '2026-12-12', 'running'),
    r('E', '2026-12-11'), r('E', '2026-12-12'), r('E', '2026-12-16', 'ok'), r('GONE', '2026-12-15'), r('GONE', '2026-12-16')];
  const out = xeroNotArriving([site('A'), site('B'), site('C'), site('D'), site('E', { startDate: '2026-12-14' }), site('NEW', { connectedAt: '2026-12-16T00:00:00Z' }), site('SOON', { startDate: '2027-01-01' })], rows, NOW);
  assert.deepEqual(out, { behind: [{ locationId: 'A', days: 2 }], quiet: ['D'] });
  assert.deepEqual(xeroNotArriving(null, null, NOW), { behind: [], quiet: [] });
});

test('the watchdog says both in plain words', () => {
  const f = evaluate({ reachable: true, xeroBehind: [{ venue: 'Cafe Four', count: 3 }], xeroLimit: connectionLimitWarning(5, 5) });
  assert.deepEqual(f.map((x) => [x.signal, x.severity]), [['xero_behind', 'warn'], ['xero_limit', 'warn']]);
  assert.match(f[0].body, /^3 recent days of sales at Cafe Four have not reached Xero\.$/);
  assert.match(f[1].body, /^All 5 places are used\. .*refused\.$/);
  assert.deepEqual(evaluate({ reachable: true, xeroBehind: [], xeroLimit: null }), []);
  for (const k of ['xero_behind', 'xero_limit']) assert.doesNotMatch(JSON.stringify(SIGNALS[k]) + SIGNALS[k].say({ count: 2, venue: 'x' }), /[–—]|\btill/i);
  const run = read('scripts/watchdog/run.mjs'); const fn = read('supabase/functions/watchdog-status/index.ts');
  assert.match(run, /xeroBehind: body\.xeroBehind \|\| \[\]/); assert.match(run, /xeroLimit: body\.xeroLimit \|\| null/);
  assert.match(fn, /\n {6}xeroBehind,\n {6}xeroLimit,\n/);
});

test('taking a connection off at Xero: the right call, already gone is fine, a refusal is said', async () => {
  const real = globalThis.fetch; const calls = [];
  const answer = (status, body = {}) => { globalThis.fetch = async (u, o) => { calls.push([o.method, String(u), o.body || null]); return { ok: status < 400, status, text: async () => '', json: async () => body }; }; };
  try {
    answer(204); await removeConnection('T', 'c/1');
    assert.deepEqual(calls.pop().slice(0, 2), ['DELETE', 'https://api.xero.com/connections/c%2F1']);
    answer(404); await removeConnection('T', 'c1');
    answer(403); await assert.rejects(removeConnection('T', 'c1'), /403/);
    answer(200, { access_token: 'APP' }); assert.equal(await appConnectionsToken('i', 's'), 'APP');
    assert.equal(calls.pop()[2], 'grant_type=client_credentials&scope=app.connections');
  } finally { globalThis.fetch = real; }
});

test('the day is posted before missed days are looked for, and the tidy answers only our own server', () => {
  const s = read('supabase/functions/xero-sales/index.ts');
  const post = s.indexOf('const answer = await postTheDay();');
  assert.ok(post > 0 && s.indexOf('if (auto && !dryRun && gapScanDue(locationId, now)) await scanForGaps();') > post);
  assert.equal(s.match(/await scanXeroGaps\(sb, platform, locationId, \{ now, venue \}\)/g)?.length, 1);
  const c = read('supabase/functions/xero-connect/index.ts');
  const tidy = c.slice(c.indexOf("if (action === 'tidy')"), c.indexOf("const locationId = body.locationId;"));
  assert.match(tidy, /!== SERVICE_ROLE \|\| !SERVICE_ROLE\) return json\(\{ error: 'Unauthorized' \}, 401\)/);
  assert.ok(c.indexOf('if (picked.otherLogin) await leaveNothingBehind') < c.indexOf("'org_gone'));"));
  assert.match(c, /if \(signedIn && listed\) await leaveNothingBehind\(signedIn, listed\);/);
  // A late sign in is never exchanged: the new set would replace the one their other sites hold.
  const late = c.slice(c.indexOf('Too late: the code is NOT exchanged'), c.indexOf('let signedIn'));
  assert.match(late, /'expired'\)\);/); assert.doesNotMatch(late, /exchangeCode\(/);
});

test('the SQL finds a stopped run by its lock, not by its status, and saves the sign in first', () => {
  const sql = read('supabase/migrations/20270204a_OPS_xero_spread_and_tidy.sql');
  assert.equal(sql.match(/s\.status <> 'ok' and s\.detail \? 'lock'/g)?.length, 2);
  assert.ok(sql.indexOf("'action', 'status'") < sql.indexOf("'auto', true"));
  assert.match(read('supabase/functions/_shared/syncRun.ts'), /delete \(detail as any\)\.lock;/);
});
