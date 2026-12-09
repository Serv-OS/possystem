// 5.12.258: Back Office Reports in the new look (design language v1). Reports, Stock and GP,
// Inventory reports and Card payments. Look only: no figure, filter or export changed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const DIR = new URL('../backoffice/sections/reports/', import.meta.url);
const files = readdirSync(DIR).filter((f) => f.endsWith('.jsx'));
// Style object sizes under 15 (fontSize: 12). SVG chart text (fontSize="12") is drawn inside a scaled chart.
const SMALL = /fontSize:\s*(?:[0-9]|1[0-4])(?:\.\d+)?\b(?!\d)/g;

test('the report pages sit in the new look wrapper', () => {
  const app = read('../backoffice/BackOfficeApp.jsx');
  assert.match(app, /section === 'reports'\s+&& <InventoryLook where="Reports"><BOReports/);
  assert.match(app, /section === 'stock-gp' && <InventoryLook where="Reports"><BOReports/);
  assert.match(app, /section === 'stock-reports' && <InventoryLook><StockSiteGate/);
  assert.match(app, /section === 'card-payments' && <InventoryLook where="Payments"><CardPayments \/><\/InventoryLook>/);
});

test('no text under 15px in any report, but for chart axis numbers and the printed Z report', () => {
  // The Z report is PRINTED from the screen on an 80mm receipt: its sizes are the receipt's.
  // _charts.jsx keeps 13px hour and axis numbers inside the heatmap and the hour bars.
  const allowed = { 'ZReport.jsx': Infinity, 'ZReportGroups.jsx': Infinity, '_charts.jsx': 6, 'reportKit.jsx': 6 };
  for (const f of files) {
    const n = (read(`../backoffice/sections/reports/${f}`).match(SMALL) || []).length;
    assert.ok(n <= (allowed[f] ?? 0), `${f}: ${n} sizes under 15px`);
  }
  for (const f of ['BOReports.jsx', 'StockReports.jsx', 'CardPayments.jsx', 'Transactions.jsx']) {
    assert.equal((read(`../backoffice/sections/${f}`).match(SMALL) || []).length, 0, f);
  }
});

test('the printed Z report keeps its receipt sizes', () => {
  const z = read('../backoffice/sections/reports/ZReport.jsx');
  assert.match(z, /const ROW = \{ display:'flex', justifyContent:'space-between', padding:'3px 0', fontSize:11, lineHeight:1\.5 \};/);
  assert.match(z, /id="zreport-print-area"/);
  assert.match(z, /maxWidth:360/);
});

test('the shell: full width, the shared header card, 44px controls, no capitals labels', () => {
  const shell = read('../backoffice/sections/BOReports.jsx');
  assert.match(shell, /className="sv-form sv-report"/);
  assert.doesNotMatch(shell, /maxWidth: isStock \? 1400 : 1100/);
  assert.match(shell, /<h1 className="sv-h1">\{current\?\.label \|\| view\}<\/h1>/);
  assert.match(shell, /const selectSt = \{ padding:'0 12px', minHeight:44,/);
  const cat = read('../backoffice/sections/reports/Catalog.jsx');
  assert.match(cat, /<h1 className="sv-h1">Reports<\/h1>/);
  assert.doesNotMatch(cat, />CATEGORIES<|>REPORTS<|>Catalog</);
  const stock = read('../backoffice/sections/StockReports.jsx');
  assert.match(stock, /<div className="sv-where">Inventory<\/div>/);
  assert.doesNotMatch(stock, />INVENTORY</);
  const kit = read('../backoffice/kit/svKit.js');
  assert.match(kit, /\.sv-report select,\.sv-report input:not\(\[type=checkbox\]\)/);
  assert.match(kit, /\.sv-report \[style\*="grid-template-columns"\]\{column-gap:14px\}/);
});

test('the big number tiles and the export button are design language sizes', () => {
  const c = read('../backoffice/sections/reports/_charts.jsx');
  assert.match(c, /fontSize:32, fontWeight:800, color, fontFamily:'var\(--font-mono\)'/);
  assert.match(c, /padding:'0 18px', minHeight:44, borderRadius:12/);
  assert.match(c, /<Icon name="download" size=\{17\}\/>\{label\}/);
  assert.doesNotMatch(c, /textTransform:'uppercase'/);
});

test('words on the changed headers: no dashes, POS never till', () => {
  for (const p of ['../backoffice/sections/reports/Catalog.jsx', '../backoffice/sections/StockReports.jsx']) {
    const src = read(p);
    for (const m of src.matchAll(/className="sv-sub">([\s\S]*?)<\/p>/g)) { assert.doesNotMatch(m[1], /[–—]/, p); assert.doesNotMatch(m[1], /\btill\b/i, p); }
  }
});
