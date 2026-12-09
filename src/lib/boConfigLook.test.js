// 5.12.244: Discounts, Tax and Challenge ID in the new look (Design Language v1, batch 3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const FILES = ['../backoffice/sections/DiscountManager.jsx', '../backoffice/sections/TaxManager.jsx',
  '../backoffice/sections/Challenge21.jsx', '../backoffice/sections/Challenge21Report.jsx'];

test('Discounts, Tax and Challenge ID: nothing under 15px, no shouting labels', () => {
  for (const f of FILES) {
    const src = read(f);
    for (const m of src.matchAll(/fontSize:\s*([0-9.]+)/g)) assert.ok(Number(m[1]) >= 15, `${f} fontSize ${m[1]}`);
    assert.doesNotMatch(src, /textTransform:\s*'uppercase'/, f);
  }
});

test('each page is in the kit: full width, the hello header, the kit tabs', () => {
  for (const f of FILES.slice(0, 3)) {
    const src = read(f);
    assert.match(src, /className="sv bo-wide sv-page sv-form"/, f);
    assert.match(src, /<style>\{SV_CSS\}<\/style>/, f);
    assert.match(src, /className="sv-hello"/, f);
    assert.match(src, /className="sv-tab"/, f);
  }
});

test('no dashes in the words these pages show', () => {
  for (const f of FILES) {
    const lines = read(f).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)).map((l) => l.split(' // ')[0]);
    for (const l of lines) assert.doesNotMatch(l, / — |–/, `${f}: ${l.trim().slice(0, 80)}`);
  }
});

// 5.12.245: Floor plan. The panels and pop ups follow the kit; the table tiles on the plan keep their
// own sizes, because they mirror the POS floor and scale with each table.
test('Floor plan: panels and pop ups 15px and up, tiles untouched, no capitals labels outside the plan', () => {
  const src = read('../backoffice/sections/FloorPlanBuilder.jsx');
  const lines = src.split('\n');
  const a = lines.findIndex((l) => l.includes("position:'absolute', top:6, left:Math.max(8, minX)")) - 3;
  const b = lines.findIndex((l) => l.includes("isSelected && <div style={{ position:'absolute', top:-8, right:-8")) + 1;
  assert.ok(a > 0 && b > a, 'found the plan tiles');
  lines.forEach((l, i) => {
    if (i >= a && i <= b) return;
    for (const m of l.matchAll(/fontSize:\s*([0-9.]+)/g)) assert.ok(Number(m[1]) >= 15, `line ${i + 1} fontSize ${m[1]}`);
    assert.doesNotMatch(l, /textTransform:\s*'uppercase'/, `line ${i + 1}`);
    if (!/^\s*(\/\/|\*|\/\*|\{\/\*)/.test(l)) assert.doesNotMatch(l.split(' // ')[0], / — |–/, `line ${i + 1}`);
  });
  assert.match(src, /className="sv sv-form bo-workspace"/, 'edge to edge, like the Menu manager');
  assert.match(src, /<button key=\{c\} data-sw/, 'colour dots stay round');
});

test('Floor plan 5.12.247: the plan zooms to fill the work area and drags are divided back by the zoom', () => {
  const src = read('../backoffice/sections/FloorPlanBuilder.jsx');
  assert.match(src, /transform:`scale\(\$\{zoom\}\)`/, 'the plan is drawn zoomed');
  assert.match(src, /\(e\.clientX - rect\.left\) \/ z - dragOffset\.x/, 'a drag is in plan pixels, not screen pixels');
  assert.match(src, /setZoomPick\(null\)/, 'Fit puts the zoom back to fit the screen');
  assert.doesNotMatch(src, /Section changes save straight away\. \{TILLS_TEXT\}/, 'no dumped save note in the side panel');
});

test('Inventory 5.12.248: the seven pages sit in the new look wrapper, other pages do not', () => {
  const app = read('../backoffice/BackOfficeApp.jsx');
  for (const s of ['inventory', 'stock-overview', 'stock-counts', 'stock-areas', 'stock-transfers', 'wastage', 'stock-items']) {
    assert.match(app, new RegExp(`section === '${s}'\\s*&& <InventoryLook>`), s);
  }
  assert.doesNotMatch(app, /section === 'stock-reports' && <InventoryLook>/);
  const look = read('../backoffice/kit/InventoryLook.jsx');
  assert.match(look, /className="sv bo-workspace"/, 'fills the whole page');
  const msm = read('../backoffice/sections/msm/msmUi.jsx');
  assert.match(msm, /minHeight: small \? 44 : 48/, 'new look buttons 48 (44 small)');
  for (const p of ['StockOverview', 'StockCounts', 'StockAreas', 'StockTransfers', 'Wastage']) {
    const src = read(`../backoffice/sections/${p}.jsx`);
    assert.match(src, /className="sv-hello"/, p);
    assert.doesNotMatch(src, /maxWidth: (760|900|1040) \}/, `${p} no width cap`);
  }
});

test('Floor plan 5.12.248: small tables keep their words inside, and Fit never zooms past 1.25', () => {
  const src = read('../backoffice/sections/FloorPlanBuilder.jsx');
  assert.match(src, /whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis'/);
  assert.match(src, /side >= 70 \? `\$\{table\.maxCovers\} seats` : side >= 44 \? String\(table\.maxCovers\) : null/);
  assert.match(src, /Math\.min\(1\.25, Math\.max\(0\.6,/);
});

test('Produce 5.12.249: Recipes, Batches and Central kitchen in the new look, headed Produce', () => {
  const app = read('../backoffice/BackOfficeApp.jsx');
  for (const s of ['recipes', 'batches', 'central-kitchen']) {
    assert.match(app, new RegExp(`section === '${s}'\\s*&& <InventoryLook where="Produce">`), s);
  }
  const kit = read('../backoffice/sections/stock/stockUi.jsx');
  assert.match(kit, /<div className="sv-where">\{where\}<\/div>/, 'the section name comes from the wrapper');
  const rk = read('../backoffice/sections/reports/reportKit.jsx');
  assert.match(rk, /if \(sv\) \{\s+return \(\s+<div className="sv-hello">/, 'report style header goes new look inside the wrapper only');
  for (const p of ['RecipesSite', 'BatchesSite']) {
    const src = read(`../backoffice/sections/produce/${p}.jsx`);
    assert.doesNotMatch(src, /maxWidth: (780|880|1000)/, `${p} no width cap`);
    assert.doesNotMatch(src, /eyebrow="PRODUCE"/, `${p} no capitals label`);
    assert.doesNotMatch(src, /fontSize: ?(1[0-4]|1[0-4]\.5)\b/, `${p} no text under 15`);
  }
});

test('Purchasing 5.12.251: all ten pages in the new look, headed Purchasing, no page width caps', () => {
  const app = read('../backoffice/BackOfficeApp.jsx');
  for (const s of ['order-pad', 'due-to-order', 'forecast', 'suppliers', 'purchase-orders', 'stock-deliveries', 'invoices', 'credits', 'price-changes', 'budgets']) {
    assert.match(app, new RegExp(`section === '${s}'\\s*&& <InventoryLook where="Purchasing">`), s);
  }
  assert.doesNotMatch(app, /section === 'stock-reports' && <InventoryLook/, 'Reports not yet');
  for (const p of ['OrderPad', 'purchasing/InvoicesSite', 'purchasing/PriceChangesSite', 'purchasing/PurchaseOrdersSite', 'stock/suppliers/SuppliersSplit']) {
    const src = read(`../backoffice/sections/${p}.jsx`);
    assert.doesNotMatch(src, /eyebrow="PURCHASING"/, p);
    assert.doesNotMatch(src, /maxWidth: (640|860|900|980|1000|1180)\b/, `${p} no width cap`);
  }
});
