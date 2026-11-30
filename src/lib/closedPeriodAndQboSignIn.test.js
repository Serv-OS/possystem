// 5.12.154: hours added to a closed pay period are paid in the next run; the QuickBooks sign in
// finishes only for the ServOS user who started it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { safeReturnUrl } from '../../supabase/functions/_shared/qboPlan.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('payroll: late timesheets inside a closed run are paid in the next period, pending ones stop the close', () => {
  const s = read('supabase/functions/workforce-compute/index.ts');
  // Only runs before this period, only when this period is not itself closed.
  assert.match(s, /if \(!existingRun\) \{\s*const \{ data: pastRuns/);
  assert.match(s, /\.lt\('period_start', from\)/);
  // Unpaid, approved or pending, before this period, read in pages.
  assert.match(s, /\.in\('status', \['approved', 'pending'\]\)\.is\('payroll_run_id', null\)/);
  assert.match(s, /\.gte\('clock_in', earliest\)\.lt\('clock_in', fromTs\)/);
  assert.match(s, /\.range\(off, off \+ 999\)/);
  // Only days inside a closed run count (a period never closed in ServOS is never paid twice).
  assert.match(s, /if \(!wins\.some\(\(w\) => ms >= w\.a && ms < w\.b\)\) continue;/);
  // Approved late sheets join the period's sheets, so base pay and the close's paid marking include them.
  assert.match(s, /if \(lateSheets\.length && tss\) \(tss as any\[\]\)\.push\(\.\.\.lateSheets\)/);
  assert.match(s, /const tsIds = \(tss \?\? \[\]\)\.filter\(\(t: any\) => t\.status === 'approved'\)/);
  // A closed period reads only what its own run paid; an open one never counts another run's sheets.
  assert.match(s, /t\.status === 'paid' && \(!t\.payroll_run_id \|\| t\.payroll_run_id === existingRun\.id\)/);
  assert.match(s, /: !\(t\.status === 'paid' && t\.payroll_run_id\)\)/);
  assert.ok(s.indexOf("t.payroll_run_id === existingRun.id") < s.indexOf('const base: Record<string'));
  // Late hours are in the line's regular hours, so the payroll CSV pays them.
  assert.match(s, /line\.regular_hours = round2\(\(o\?\.regular \?\? 0\) \+ \(lateHoursOf\[id\] \|\| 0\)\)/);
  // A late pending sheet blocks the close; the screen is told.
  assert.match(s, /if \(closing && latePending > 0\)/);
  assert.match(s, /\.\.\.\(lateTimesheets \? \{ lateTimesheets \} : \{\}\)/);
  // The late block runs before the close checks.
  assert.ok(s.indexOf('let lateSheets') < s.indexOf('if (closing && latePending > 0)'));
  assert.ok(s.indexOf('if (closing && latePending > 0)') < s.indexOf('const tsIds = '));
});

test('payroll screen shows late timesheets and blocks the close while one is pending', () => {
  const s = read('src/backoffice/sections/workforce/WfPayroll.jsx');
  assert.match(s, /run\.lateTimesheets\?\.pending > 0/);
  assert.match(s, /run\.lateTimesheets\?\.count > 0/);
  assert.match(s, /disabled=\{closing \|\| computing \|\| run\.pendingTimesheets > 0 \|\| run\.lateTimesheets\?\.pending > 0\}/);
  const t = read('src/backoffice/sections/workforce/WfTimesheets.jsx');
  assert.match(t, /const lateNote = /);
  assert.equal((t.match(/lateNote\(/g) || []).length, 3, 'used on add from shift, add and approve');
});

test('QuickBooks sign in: the callback stores nothing, the same signed in user finishes it', () => {
  const s = read('supabase/functions/qbo-connect/index.ts');
  const get = s.slice(s.indexOf("if (req.method === 'GET') {"), s.indexOf('// ── POST actions'));
  assert.doesNotMatch(get, /exchangeCode|upsert|linkSite/, 'nothing exchanged or linked in the callback');
  assert.match(get, /'qbo', 'finish'\), 'qbo_code', code\), 'qbo_realm', realmId\), 'qbo_state'/);
  assert.match(s, /if \(body\.action === 'oauth_finish'\) return await oauthFinish\(req, body\);/);
  const fin = s.slice(s.indexOf('async function oauthFinish'), s.indexOf('Deno.serve('));
  assert.match(fin, /const acc = await requireAccess\(req, String\(payload\.loc\)\)/);
  assert.match(fin, /String\(payload\.uid\) !== String\(acc\.userId\)/);
  assert.ok(fin.indexOf('payload.uid') < fin.indexOf('exchangeCode('), 'the user is checked before the code is used');
  assert.match(fin, /Date\.now\(\) - Number\(payload\.ts\) > 10 \* 60 \* 1000/);
  // The tokens must open the company named in the address bar before anything is written.
  assert.ok(fin.indexOf('companyFacts({ realm_id: realmId, environment }') < fin.indexOf("from('qbo_connections')"));
  assert.match(fin, /return json\(\{ ok: false, result: 'invalid' \}\);\n    \}/);
  // Back Office opens the QuickBooks screen on the way back, so the finish can run.
  assert.match(read('src/backoffice/BackOfficeApp.jsx'), /else if \(new URLSearchParams\(qs\)\.get\('qbo'\)\) setSection\('quickbooks'\);/);
  const ui = read('src/backoffice/sections/QuickBooksIntegration.jsx');
  assert.match(ui, /\['qbo', 'qbo_code', 'qbo_realm', 'qbo_state'\]\.forEach\(\(k\) => p\.delete\(k\)\)/);
  assert.match(ui, /if \(finishedCodes\.has\(code\)\) return;/);
  assert.ok(ui.indexOf('replaceState') < ui.indexOf('qboOAuthFinish(code'), 'the code leaves the address bar first');
});

test('QuickBooks return address: our own app only', () => {
  const fb = 'https://app.serv-os.app/?mode=office';
  assert.equal(safeReturnUrl('https://app.serv-os.app/?mode=office&s=quickbooks', fb), 'https://app.serv-os.app/?mode=office&s=quickbooks');
  assert.equal(safeReturnUrl('https://someone.vercel.app/?x', fb), fb);
  assert.equal(safeReturnUrl('http://localhost:5173/', fb), 'http://localhost:5173/');
});
