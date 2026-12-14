// A kitchen screen learns its centre after pairing (14 Dec 2026, kdsCentre.js + 20270126a).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { centreFromStatus, CENTRE_CHECK_MS } from './kdsCentre.js';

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
  assert.match(src, /import \{ centreFromStatus, CENTRE_CHECK_MS \} from '..\/..\/lib\/kds\/kdsCentre';/);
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
