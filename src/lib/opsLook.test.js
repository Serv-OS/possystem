// 5.12.259: Back Office Operations (10 pages) and four Reports pages (Shifts, Close day, Petty
// cash, Tables Ready) in the new look (design language v1). Look and words only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const OPS = ['OpsOverview', 'OpsTemperature', 'OpsChecklists', 'OpsPrepSchedule', 'OpsMaintenance', 'OpsNotifications', 'OpsCompliance', 'OpsDevices', 'OpsDocuments', 'OpsForms'];
const REPORTS = ['Shift', 'EODClose', 'PettyCash', 'WaitlistInsights'];
const SMALL = /fontSize:\s*(?:[0-9]|1[0-4])(?:\.\d+)?\b(?!\d)/g;

test('every page sits in the new look wrapper, headed Operations or Reports', () => {
  const app = read('../backoffice/BackOfficeApp.jsx');
  for (const s of ['ops-overview', 'ops-temperature', 'ops-checklists', 'ops-prep', 'ops-maintenance', 'ops-notifications', 'ops-compliance', 'ops-devices', 'ops-documents', 'ops-forms']) {
    assert.match(app, new RegExp(`section === '${s}'\\s+&& <InventoryLook where="Operations">`), s);
  }
  for (const s of ['shift', 'eod', 'pettycash', 'waitlist-insights']) {
    assert.match(app, new RegExp(`section === '${s}'\\s+&& <InventoryLook where="Reports">`), s);
  }
});

test('each page: the shared header card, the whole width, nothing under 15px', () => {
  for (const [dir, names] of [['operations/', OPS], ['', REPORTS]]) {
    for (const n of names) {
      const src = read(`../backoffice/sections/${dir}${n}.jsx`);
      assert.match(src, /className="sv-hello"/, `${n} header card`);
      assert.match(src, /className="sv-h1"/, `${n} title`);
      assert.match(src, /className="sv-form sv-report"/, `${n} page root`);
      assert.equal((src.match(SMALL) || []).length, 0, `${n} text under 15px`);
      assert.doesNotMatch(src, /maxWidth:\s*(640|720|760|780|820|860|1100)\b/, `${n} width cap`);
    }
  }
});

test('the printed compliance report keeps its own sizes (it is a separate printed page)', () => {
  const c = read('../backoffice/sections/operations/OpsCompliance.jsx');
  assert.match(c, /<h1>Food Safety Compliance Report<\/h1>/);
  assert.match(c, /<!doctype html>/);
});

test('buttons with no size of their own are 16px on these pages', () => {
  assert.match(read('../backoffice/kit/svKit.js'), /\.sv-report button,\.sv-report \.btn\{font-size:16px\}/);
});

test('the headers and the reworded lines: no dashes, POS never till, no build words', () => {
  for (const [dir, names] of [['operations/', OPS], ['', REPORTS]]) {
    for (const n of names) {
      const src = read(`../backoffice/sections/${dir}${n}.jsx`);
      for (const m of src.matchAll(/className="sv-sub">([^<{]*)</g)) { assert.doesNotMatch(m[1], /[–—]/, n); assert.doesNotMatch(m[1], /\btill\b/i, n); }
      assert.doesNotMatch(src, /at app mount\. If/, n);
    }
  }
});
