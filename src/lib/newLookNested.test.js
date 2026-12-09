// 5.12.261: a restyled page is only done when every piece it draws is done. Peter, 9 Dec 2026, on the
// Team page: "still a lot of smaller text inside the team section" (the Sites box is its own file,
// TillSitesPanel.jsx, and the size pass had missed it). This walks every local .jsx a restyled page
// imports, however deep, and fails on text under 15px.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync, statSync } from 'node:fs';
import { dirname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC = normalize(join(dirname(fileURLToPath(import.meta.url)), '..'));
const SMALL = /fontSize:\s*(?:[0-9]|1[0-4])(?:\.\d+)?\b(?!\d)/g;
const dir = (d) => readdirSync(join(SRC, d)).filter((f) => f.endsWith('.jsx')).map((f) => `${d}/${f}`);

// The pages in the new look so far: everything Back Office draws inside the new look wrapper
// (<InventoryLook>), read from BackOfficeApp itself so a new batch is covered the day it is wrapped,
// plus the pages restyled before the wrapper existed.
const APP = readFileSync(join(SRC, 'backoffice/BackOfficeApp.jsx'), 'utf8');
const IMPORTS = Object.fromEntries([...APP.matchAll(/import (\w+) from '\.\/([^']+)'/g), ...APP.matchAll(/const (\w+) = lazy\(\(\) => import\('\.\/([^']+)'\)\)/g)].map((m) => [m[1], `backoffice/${m[2]}.jsx`]));
const WRAPPED = [...new Set([...APP.matchAll(/<InventoryLook[^>]*>(?:<StockSiteGate[^>]*>\{\(id\) => )?<(\w+)/g)].map((m) => m[1]))];
const ROOTS = [
  ...WRAPPED.map((n) => IMPORTS[n]).filter(Boolean),
  ...dir('backoffice/sections/workforce'), ...dir('backoffice/sections/operations'), ...dir('backoffice/sections/reports'),
  'backoffice/sections/msm/MultiSiteMenu.jsx',   // 5.12.263: wrapped through a Suspense, so named here
  ...['HeadOffice', 'MenuManager', 'DiscountManager', 'TaxManager', 'Challenge21', 'FloorPlanBuilder', 'AiManager'].map((f) => `backoffice/sections/${f}.jsx`),
];

// Allowed to keep smaller sizes, each for a stated reason. A number is the most allowed.
const ALLOWED = {
  // Printed from the screen on an 80mm receipt.
  'backoffice/sections/reports/ZReport.jsx': Infinity, 'backoffice/sections/reports/ZReportGroups.jsx': Infinity,
  // 5.12.263: the receipt preview is drawn at the size of the 80mm paper (9 sizes, all in ReceiptPreview).
  'backoffice/sections/ReceiptBranding.jsx': 9,
  // Chart axis numbers (the agreed exception).
  'backoffice/sections/reports/_charts.jsx': 6,
  // Shared pieces that only draw big inside a new look page (the old size is the other branch).
  'backoffice/sections/reports/reportKit.jsx': 6, 'backoffice/sections/stock/stockUi.jsx': 8, 'backoffice/sections/msm/msmUi.jsx': 2,
  // Also drawn by the Staff app, Manager app, Operations app or the customer pages: Back Office only
  // rule (Peter, 8 Dec), so they are not touched here.
  'staff/StaffChat.jsx': Infinity, 'staff/ChatReports.jsx': Infinity,
  'components/OpsDocViewer.jsx': Infinity, 'components/AddressAutocomplete.jsx': Infinity,
  'surfaces/shared/AiActionItems.jsx': Infinity, 'surfaces/shared/AiAlertsControl.jsx': Infinity,
  'components/PosWasteModal.jsx': Infinity, 'components/ManagerPinPrompt.jsx': Infinity,
  // The floor plan's table tiles mirror the POS floor and scale with the table.
  'backoffice/sections/FloorPlanBuilder.jsx': 2,
  // The count badge on the AI bell (one or two digits in a small circle).
  'backoffice/sections/AiManager.jsx': 1,
};

function resolve(from, imp) {
  const base = normalize(join(SRC, dirname(from), imp));
  for (const ext of ['', '.jsx', '.js']) {
    const p = base + ext;
    if (existsSync(p) && statSync(p).isFile()) return p.slice(SRC.length + 1);
  }
  return null;
}

test('every piece a restyled page draws has no text under 15px', () => {
  const seen = new Set(); const todo = [...ROOTS]; const bad = [];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f) || !existsSync(join(SRC, f))) continue;
    seen.add(f);
    const src = readFileSync(join(SRC, f), 'utf8');
    if (f.endsWith('.jsx')) {
      const n = (src.match(SMALL) || []).length;
      if (n > (ALLOWED[f] ?? 0)) bad.push(`${f}: ${n}`);
    }
    for (const m of src.matchAll(/from '(\.{1,2}\/[^']+)'/g)) {
      const r = resolve(f, m[1]);
      if (r && r.endsWith('.jsx') && !seen.has(r)) todo.push(r);
    }
  }
  assert.deepEqual(bad, [], 'pieces with text under 15px');
  assert.ok(seen.has('backoffice/sections/TillSitesPanel.jsx'), 'the Team page Sites box is walked');
  assert.ok(WRAPPED.length >= 35 && seen.size >= 200, `walked ${seen.size} files from ${WRAPPED.length} wrapped pages`);
});
