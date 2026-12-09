// 5.12.260: Back Office Team and Workforce (14 pages) in the new look, and the switches on the
// Operations pages put right (Peter, 9 Dec 2026: the Alert rules switch had been stretched square).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const SMALL = /fontSize:\s*(?:[0-9]|1[0-4])(?:\.\d+)?\b(?!\d)/g;
const WF = readdirSync(new URL('../backoffice/sections/workforce/', import.meta.url)).filter((f) => f.endsWith('.jsx'));

test('Team and every Workforce page sit in the new look wrapper', () => {
  const app = read('../backoffice/BackOfficeApp.jsx');
  assert.match(app, /section\?\.startsWith\('wf-'\) && <InventoryLook where="Workforce"><Workforce section=\{section\} orgCtx=\{orgCtx\} \/><\/InventoryLook>/);
  assert.match(app, /section === 'staff'\s+&& <InventoryLook where="Team"><StaffManager orgCtx=\{orgCtx\} \/><\/InventoryLook>/);
});

test('nothing under 15px in the Workforce pages, their shared kit, or Team', () => {
  for (const f of WF) assert.equal((read(`../backoffice/sections/workforce/${f}`).match(SMALL) || []).length, 0, f);
  for (const p of ['../backoffice/sections/Workforce.jsx', '../backoffice/sections/StaffManager.jsx', '../staff/wfUi.jsx']) {
    assert.equal((read(p).match(SMALL) || []).length, 0, p);
  }
});

test('the shared Workforce kit: 15px labels and table heads with no capitals, 16px cells and boxes', () => {
  const kit = read('../staff/wfUi.jsx');
  assert.match(kit, /export const labelStyle = \{ display: 'block', fontSize:15, fontWeight: 600,/);
  assert.match(kit, /export const th = \{ padding: '12px 12px', textAlign: 'left', fontSize:15, fontWeight: 600,/);
  assert.match(kit, /export const td = \{ padding: '12px 12px',[^}]*fontSize:16 \}/);
  assert.match(kit, /height: 46, fontSize:16/);
  for (const line of kit.split('\n').filter((l) => /^export const (labelStyle|th) =/.test(l))) assert.doesNotMatch(line, /uppercase|letterSpacing/);
});

test('both shells use the shared header card and the whole width', () => {
  const wf = read('../backoffice/sections/Workforce.jsx');
  assert.match(wf, /<div className="sv-where">Workforce, \{locName\}<\/div>/);
  assert.match(wf, /<h1 className="sv-h1">\{title\}<\/h1>/);
  assert.match(wf, /className="sv-form sv-report"/);
  const team = read('../backoffice/sections/StaffManager.jsx');
  assert.match(team, /<h1 className="sv-h1">Staff and access<\/h1>/);
  assert.match(team, /<div className="sv-where">Team<\/div>/);
});

test('switches and colour dots are never stretched by the 44px button rule', () => {
  const kit = read('../backoffice/kit/svKit.js');
  assert.match(kit, /\.sv-form button:not\(\[data-sw\]\)\{min-height:44px\}/);
  const alerts = read('../backoffice/sections/operations/OpsNotifications.jsx');
  assert.match(alerts, /<button data-sw onClick=\{\(\) => onPatch\(type, 'active', !rule\.active\)\}[^>]*width: 46, height: 26, borderRadius: 13/);
  const lists = read('../backoffice/sections/operations/OpsChecklists.jsx');
  assert.match(lists, /<button data-sw onClick=\{onToggle\}[^>]*width: 46, height: 26, borderRadius: 13/);
  const team = read('../backoffice/sections/StaffManager.jsx');
  assert.equal((team.match(/<button data-sw key=\{c\}/g) || []).length, 2, 'both colour pickers');
  // Any small fixed-height button on a restyled page must carry data-sw.
  const pages = ['Workforce.jsx', 'StaffManager.jsx', 'Shift.jsx', 'EODClose.jsx', 'PettyCash.jsx', 'WaitlistInsights.jsx',
    'PrintRouting.jsx', 'ReceiptBranding.jsx', 'PrintAgentKeys.jsx',   // 5.12.263
    ...WF.map((f) => `workforce/${f}`),
    ...readdirSync(new URL('../backoffice/sections/operations/', import.meta.url)).filter((f) => f.endsWith('.jsx')).map((f) => `operations/${f}`)];
  for (const p of pages) {
    for (const m of read(`../backoffice/sections/${p}`).matchAll(/<button(?![^>]*data-sw)[^>]*?style=\{\{[^}]*?[ ,{]height: ?(\d+)[,} ]/g)) {
      assert.ok(Number(m[1]) >= 36, `${p}: a ${m[1]}px button without data-sw would be stretched`);
    }
  }
});
