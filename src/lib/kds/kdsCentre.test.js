// A kitchen screen learns its centre after pairing (14 Dec 2026, kdsCentre.js + 20270126a).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { centreFromStatus, centreLabelFor, looksLikeCentreId, CENTRE_CHECK_MS } from './kdsCentre.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const DEV = '11111111-1111-4111-8111-111111111111';

test('the answer for this device says its centre', () => {
  assert.deepEqual(centreFromStatus({ bound: true, device_id: DEV, centre_id: 'pc-pizza' }, DEV), { known: true, centreId: 'pc-pizza' });
});
test('linked to no centre is an answer too: the screen shows every station', () => {
  assert.deepEqual(centreFromStatus({ bound: true, device_id: DEV, centre_id: null }, DEV), { known: true, centreId: null });
  assert.deepEqual(centreFromStatus({ bound: true, device_id: DEV, centre_id: '  ' }, DEV), { known: true, centreId: null });
});
test('a database without 20270126a gives no centre key: the screen keeps what it has', () => {
  assert.equal(centreFromStatus({ bound: true, device_id: DEV, name: 'KDS Test 1' }, DEV).known, false);
});
test('not bound, another device, an error or nothing: the screen keeps what it has', () => {
  assert.equal(centreFromStatus({ bound: false }, DEV).known, false);
  assert.equal(centreFromStatus({ bound: true, device_id: 'someone-else', centre_id: 'pc-x' }, DEV).known, false);
  assert.equal(centreFromStatus({ bound: true, device_id: DEV, centre_id: 'pc-x' }, null).known, false);
  assert.equal(centreFromStatus(null, DEV).known, false);
  assert.equal(centreFromStatus('oops', DEV).known, false);
  assert.equal(centreFromStatus([], DEV).known, false);
});
test('wiring: the screen asks on start and every minute, and only a known answer changes it', () => {
  const src = read('src/surfaces/kds/KDSSurface.jsx');
  assert.match(src, /import \{ centreFromStatus, centreLabelFor, CENTRE_CHECK_MS \} from '..\/..\/lib\/kds\/kdsCentre';/);
  const eff = src.slice(src.indexOf('const [centreId, setCentreId] = useState(device.centreId);'), src.indexOf('const [settings, setSettings]'));
  assert.match(eff, /supabase\.rpc\('device_status'\)/);
  assert.match(eff, /const got = centreFromStatus\(data, device\.id\);\n\s*if \(!error && got\.known\) apply\(\{ centre_id: got\.centreId \}\);/);
  assert.match(eff, /setInterval\(askServer, CENTRE_CHECK_MS\)/);
  assert.match(eff, /clearInterval\(/, 'stopped when the screen closes');
  assert.ok(CENTRE_CHECK_MS >= 30000, 'not a busy loop');
  // The older read of the screen's own row stays: it is what works where the SQL has not run.
  assert.match(eff, /supabase\.from\('devices'\)\.select\('centre_id'\)\.eq\('id', device\.id\)\.maybeSingle\(\)/);
});
test('the database file adds the centre to the live answer and nothing else', () => {
  const sql = read('supabase/migrations/20270126a_OPS_device_status_centre.sql');
  assert.match(sql, /create or replace function public\.device_status\(\)/);
  assert.match(sql, /'centre_id', d\.centre_id/);
  assert.match(sql, /where d\.device_uid = auth\.uid\(\) and d\.bound_via is not null and d\.status in \('active', 'online'\)/, 'still only the caller\'s own bound device');
  assert.match(sql, /stable security definer/);
  // The statements only (comment lines say words like "update" in plain English).
  const statements = sql.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
  assert.doesNotMatch(statements, /\b(drop|grant|revoke|alter|delete|update|insert)\b/i, 'one function replaced, nothing else touched');
  const back = read('supabase/migrations/20270126a_OPS_device_status_centre_ROLLBACK.sql');
  assert.doesNotMatch(back.slice(back.indexOf('create or replace')), /'centre_id'/);
});

// ── The centre's name, never its id (14 Dec 2026) ────────────────────────────────
const PIZZA = 'pc-1797267860934-9dot';
test('an id is never a name', () => {
  for (const id of [PIZZA, 'pc5', 'pc-1794817696826-e7tl', 'PC_12']) assert.equal(looksLikeCentreId(id), true, id);
  for (const name of ['Test Pizza', 'Hot kitchen', 'PC Bar', 'Pass', '', null, 42]) assert.equal(looksLikeCentreId(name), false, String(name));
});
test('the routing name is shown, whatever pairing stored', () => {
  assert.equal(centreLabelFor(PIZZA, 'Test Pizza', PIZZA), 'Test Pizza', 'Provo: paired after the link, the id was stored as the name');
  assert.equal(centreLabelFor(PIZZA, 'Test Pizza', null), 'Test Pizza');
});
test('with no routing name, a real paired name is used and an id never is', () => {
  assert.equal(centreLabelFor('pc1', null, 'Hot kitchen'), 'Hot kitchen');
  assert.equal(centreLabelFor(PIZZA, null, PIZZA), '', 'nothing is better than a long id');
  assert.equal(centreLabelFor(PIZZA, PIZZA, null), '');
  assert.equal(centreLabelFor(null, 'Test Pizza', 'Test Pizza'), '', 'a screen with no centre has no centre name');
});
test('wiring: the board, the station pills and pairing never show or store an id as a name', () => {
  const surf = read('src/surfaces/kds/KDSSurface.jsx');
  assert.match(surf, /const centreLabel = centreLabelFor\(centreId, centreId \? stationLabel\(centreId\) : null, device\.centreName\) \|\| null;/);
  assert.equal(surf.includes('(stationLabel(centreId) || centreId)'), false, 'the id fallback is gone');
  assert.match(surf, /\{st === 'all' \? 'All stations' : \(centreLabelFor\(st, stationLabel\(st\), null\) \|\| 'Station'\)\}/);
  const pair = read('src/surfaces/PairingScreen.jsx');
  assert.equal(pair.includes("|| data.centre_id) : null"), false, 'pairing no longer stores the id as the name');
});
test('Print routing has no dead KDS device picker', () => {
  const src = read('src/backoffice/sections/PrintRouting.jsx');
  assert.equal(src.includes('kdsDeviceId'), false);
  assert.equal(src.includes('<label style={S.label}>Assign a KDS device</label>'), false, 'the picker itself is gone (a comment may still say why)');
  assert.match(src, /const kdsForCentre = \(centreId\) => kdsDevices\.find\(k => k\.centre_id === centreId\);/, 'the page still shows the screen really linked (devices.centre_id)');
});

