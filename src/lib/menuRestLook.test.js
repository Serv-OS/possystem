// 5.12.263: Back Office Multi site menu, Production printing and Receipt in the new look.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const SMALL = /fontSize:\s*(?:[0-9]|1[0-4])(?:\.\d+)?\b(?!\d)/g;

test('the three pages sit in the new look wrapper, under their own menu section', () => {
  const app = read('../backoffice/BackOfficeApp.jsx');
  assert.match(app, /section === 'printing'\s+&& <InventoryLook where="Hardware"><PrintRouting \/><\/InventoryLook>/);
  assert.match(app, /section === 'receipt' && <InventoryLook where="Settings"><ReceiptBranding\/><\/InventoryLook>/);
  assert.match(app, /<InventoryLook where="Menu">\s*<Suspense[^>]*>Loading the Multi site menu…<\/div>\}>\s*<MultiSiteMenu /);
});

test('each has the shared header card', () => {
  const pr = read('../backoffice/sections/PrintRouting.jsx');
  assert.match(pr, /<div className="sv-where">Hardware<\/div>\s*<h1 className="sv-h1">Production printing<\/h1>/);
  const rb = read('../backoffice/sections/ReceiptBranding.jsx');
  assert.match(rb, /<div className="sv-where">Settings<\/div>\s*<h1 className="sv-h1">Receipt branding<\/h1>/);
  const msm = read('../backoffice/sections/msm/MultiSiteMenu.jsx');
  assert.match(msm, /<h1 className="sv-h1">\{menu\?\.name \|\| 'Multi site menu'\}<\/h1>/);
});

test('the receipt preview keeps the size of the paper; the form beside it does not', () => {
  const rb = read('../backoffice/sections/ReceiptBranding.jsx');
  const cut = rb.indexOf('function ReceiptPreview(');
  assert.ok(cut > 0);
  assert.equal((rb.slice(0, cut).match(SMALL) || []).length, 0, 'the form has no text under 15px');
  assert.match(rb.slice(cut), /fontFamily: 'DM Mono, Menlo, monospace', fontSize: 10\.5/, 'the paper is unchanged');
});

test('the shared Multi site menu styles are at the new look sizes, and its switch is never stretched', () => {
  const st = read('../backoffice/sections/msm/msmStyle.js');
  assert.match(st, /sub: \{ fontSize: 15,/);
  assert.match(st, /label: \{ fontSize: 15, fontWeight: 600,/);
  assert.doesNotMatch(st.split('\n').find((l) => /^\s*label: \{/.test(l)), /uppercase|letterSpacing/);
  assert.match(st, /minHeight: 44,[^}]*fontSize: 16,/);
  assert.match(read('../backoffice/sections/msm/msmUi.jsx'), /<button data-sw type="button" role="switch"/);
});
