// 5.12.266: Back Office Customers and the marketing pages in the new look.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const SMALL = /fontSize:\s*(?:[0-9]|1[0-4])(?:\.\d+)?\b(?!\d)/g;
const MK = readdirSync(new URL('../backoffice/sections/marketing/', import.meta.url)).filter((f) => f.endsWith('.jsx'));
const PAGES = { Promotions: 'Promotions', Segments: 'Segments', Campaigns: 'Campaigns', QuickSend: 'Quick send', Workflows: 'Automations',
  Forms: 'Forms', MarketingReports: 'Marketing report', WebsiteReport: 'Website report', Compliance: 'Compliance', SendingDomain: 'Email domain' };

test('every page sits in the new look wrapper', () => {
  const app = read('../backoffice/BackOfficeApp.jsx');
  for (const [id, comp] of [['promotions', 'Promotions'], ['segments', 'Segments'], ['campaigns', 'Campaigns'], ['quicksend', 'QuickSend'],
    ['workflows', 'Workflows'], ['marketing-reports', 'MarketingReports'], ['website-report', 'WebsiteReport'], ['compliance', 'Compliance']]) {
    assert.ok(app.includes(`{section === '${id}' && <InventoryLook where="Customers"><${comp} /></InventoryLook>}`), id);
  }
  assert.match(app, /section === 'marketing-forms' && <InventoryLook where="Customers"><Suspense/);
  assert.match(app, /section === 'customers'\s+&& <InventoryLook where="Customers"><Customers \/><\/InventoryLook>/);
  assert.ok(app.includes(`{section === 'sending-domain' && <InventoryLook where="Settings"><SendingDomain /></InventoryLook>}`));
});

test('each has the shared header card and owns its padding', () => {
  for (const [file, title] of Object.entries(PAGES)) {
    const src = read(`../backoffice/sections/marketing/${file}.jsx`);
    assert.ok(src.includes(`<h1 className="sv-h1">${title}</h1>`), `${file} title`);
    assert.match(src, /<div className="sv-where">(Customers|Settings)<\/div>/, `${file} section line`);
    assert.match(src, /className="sv-form sv-report" style=\{\{ padding: '24px 32px 40px', overflowY: 'auto', height: '100%'/, `${file} root`);
    assert.doesNotMatch(src, /style=\{S\.h1\}/, `${file} old heading`);
  }
  const cu = read('../backoffice/sections/Customers.jsx');
  assert.match(cu, /<div className="sv-where">Customers<\/div>\s*<h1 className="sv-h1">Customers<\/h1>/);
});

test('no text under 15px and no width caps on the cards', () => {
  for (const f of MK) {
    const src = read(`../backoffice/sections/marketing/${f}`);
    assert.equal((src.match(SMALL) || []).length, 0, f);
    for (const line of src.split('\n').filter((l) => /^  (card|kpis|two|bar):/.test(l))) assert.doesNotMatch(line, /maxWidth/, `${f}: ${line.trim().slice(0, 20)}`);
  }
  assert.equal((read('../backoffice/sections/Customers.jsx').match(SMALL) || []).length, 0);
});

test('the guards that stop a page loading without a venue are still there', () => {
  for (const file of Object.keys(PAGES)) {
    const src = read(`../backoffice/sections/marketing/${file}.jsx`);
    assert.match(src, /^  if \(loading\) return <div style=\{S\.empty\}>/m, `${file} loading`);
    assert.match(src, /^  if \(!supabase \|\| !locId\) return <div/m, `${file} venue`);
    assert.doesNotMatch(src, /ZZTEMP/);
  }
});
