/**
 * siteIdWiring.test.js: every stock screen works on the site it is handed (v5.11.89, multi site
 * stock Drop 1, map 3.4 and 9.2). Run: npm test.
 *
 * 1. The wiring. Each screen takes `{ siteId = null }`, starts from `siteId || getActiveLocationSync()`,
 *    and EVERY call it makes to a lib/stock function that takes a location passes one. The lib
 *    functions fall back to the signed in venue when handed nothing, so a missing argument would
 *    read or write at the wrong site with the picker on another one (Batches' completePlannedBatch
 *    and Stock reports' fetchBatches did exactly that on v5.11.84). The test reads the lib files to
 *    learn which argument is the location, so a new function or call is checked too.
 *
 * 2. One site companies see today's screens. Node cannot draw JSX here, so the proof is the text:
 *    each screen's Drop 1 edits are listed below with the v5.11.84 text they replaced; putting the
 *    old text back must give main's file byte for byte (sha256), and every edit listed is one that
 *    does nothing for a one site company (siteId is the signed in venue, multi is false, locked is
 *    false, nothing is paused): `x || getActiveLocationSync()` with x the same venue, a `disabled`
 *    that is false (React draws no attribute), a `...(locked ? {} : {})` that adds no style, a
 *    `{cond && <...>}` that draws nothing, the store's own slices from useSiteStockContext.
 *
 * 3. The same, drawn. Main's text (rebuilt by 2) and today's file are compiled here and rendered for
 *    a one site company the way Back Office renders it (StockScopeProvider, StockSiteGate, the
 *    signed in venue): the HTML is main's, byte for byte. The picker, the banner and the gate draw
 *    nothing new for a one site company.
 *
 * 4. Multi site stock Drop 2 (v5.11.93): today's Recipes and Batches screens moved whole into
 *    produce/RecipesSite.jsx and produce/BatchesSite.jsx (the routers Recipes.jsx and Batches.jsx send
 *    a one site company there). The wiring and identity checks read the moved files: the Drop 2 move
 *    edits (paths one folder deeper, the new name, the RecipeFactsLine import and render line) are
 *    undone first, then the Drop 1 edits, and the text from the first import line must be main
 *    f1a8f397's (the leading comment of a moved file is new, so it is left out of the hash; the
 *    oneSiteIdentity tests pin the moved files against main 3cde2fbd the same way). StockReports'
 *    Recipe GP reads the database's plate costs (stock_plate_costs) in Drop 2: its edits are listed
 *    too, and today's maths still run before the migration (needsUpdate).
 *
 * 5. Multi site stock Drop 3 (v5.11.96): Stock counts, Wastage and Transfers carry Drop 3 lines (each
 *    marked `d3 multi`) and a few changed lines; the till's waste modal reads the company's reasons
 *    and asks for a PIN only on the database's answer. Those edits are undone first (D3 below; the
 *    same tables as oneSiteIdentityInventory3.test.js, which pins them against main 4f15e759), then
 *    the Drop 1 edits. Today's Invoices and Price changes screens moved whole into purchasing/ (their
 *    move is undone the same way, hashed from the first import line). Order pad and Orders change
 *    for multi site companies in place; their one site proof against main 4f15e759 is
 *    oneSiteIdentityPurchasing.test.js (web-purchasing), which this file checks is there.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(HERE, '../..');
const readAbs = (p) => fs.readFileSync(p, 'utf8');
const sha = (t) => crypto.createHash('sha256').update(t, 'utf8').digest('hex');
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|[^:'"`])\/\/[^\n]*/g, (m, p1) => p1 + ' '.repeat(m.length - p1.length));

// ── a tiny scanner: balanced brackets, top level commas ─────────────────────────────────────────
function balanced(src, open) {
  // src[open] is '('; returns the index of the matching ')'
  let depth = 0;
  let q = null;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (q) { if (c === '\\') { i++; continue; } if (c === q) q = null; continue; }
    if (c === '\'' || c === '"' || c === '`') { q = c; continue; }
    if (c === '(' || c === '{' || c === '[') depth++;
    else if (c === ')' || c === '}' || c === ']') { depth--; if (depth === 0) return i; }
  }
  return -1;
}
function splitTop(s) {
  const out = [];
  let depth = 0, q = null, cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { cur += c; if (c === '\\') { cur += s[++i] || ''; continue; } if (c === q) q = null; continue; }
    if (c === '\'' || c === '"' || c === '`') { q = c; cur += c; continue; }
    if (c === '(' || c === '{' || c === '[') depth++;
    if (c === ')' || c === '}' || c === ']') depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** name -> index of its `locationId` parameter, for every exported function of a lib file. */
function locationParams(file) {
  const src = stripComments(readAbs(file));
  const out = new Map();
  const re = /export\s+(?:const\s+(\w+)\s*=\s*async\s*\(|(?:async\s+)?function\s+(\w+)\s*\()/g;
  let m;
  while ((m = re.exec(src))) {
    const name = m[1] || m[2];
    const open = m.index + m[0].length - 1;
    const close = balanced(src, open);
    if (close < 0) continue;
    const params = splitTop(src.slice(open + 1, close));
    const idx = params.findIndex((p) => /^locationId\b/.test(p));
    if (idx >= 0) out.set(name, idx);
  }
  return out;
}

const SCREENS = [
  'backoffice/sections/StockCounts.jsx', 'backoffice/sections/StockTransfers.jsx', 'backoffice/sections/StockAreas.jsx',
  'backoffice/sections/Wastage.jsx', 'backoffice/sections/StockReports.jsx', 'backoffice/sections/OrderPad.jsx',
  // v5.11.96 (Drop 3, contract 3.2): today's Orders, Invoices and Price changes screens moved whole into purchasing/
  'backoffice/sections/purchasing/PurchaseOrdersSite.jsx', 'backoffice/sections/purchasing/InvoicesSite.jsx', 'backoffice/sections/purchasing/PriceChangesSite.jsx',
  'backoffice/sections/produce/RecipesSite.jsx', 'backoffice/sections/produce/BatchesSite.jsx', 'components/PosWasteModal.jsx',
  // 14 Dec 2026: the one receive panel (Deliveries and Orders): every call on the order's own site
  'backoffice/sections/purchasing/ReceivePanel.jsx',
];

/** Every call a screen makes to a lib/stock function that takes a location: [{ fn, args, idx, line }]. */
function stockCalls(rel) {
  const file = path.join(SRC, rel);
  const raw = readAbs(file);
  const src = stripComments(raw);
  const calls = [];
  const imp = /import\s*\{([^}]*)\}\s*from\s*'([^']*lib\/stock\/[^']+)'/g;
  let m;
  while ((m = imp.exec(src))) {
    let lib = path.resolve(path.dirname(file), m[2]);
    if (!lib.endsWith('.js')) lib += '.js';
    if (!fs.existsSync(lib)) continue;
    const params = locationParams(lib);
    for (const spec of m[1].split(',').map((x) => x.trim()).filter(Boolean)) {
      const [orig, local = orig] = spec.split(/\s+as\s+/).map((x) => x.trim());
      if (!params.has(orig)) continue;
      const idx = params.get(orig);
      const call = new RegExp(`(^|[^.\\w])${local}\\(`, 'g');
      let c;
      while ((c = call.exec(src))) {
        const open = c.index + c[0].length - 1;
        if (src.slice(Math.max(0, c.index - 12), c.index + 1).includes('import')) continue;
        const close = balanced(src, open);
        const args = splitTop(src.slice(open + 1, close));
        const line = src.slice(0, open).split('\n').length;
        calls.push({ fn: orig, args, idx, line });
      }
    }
  }
  return calls;
}

test('every stock screen passes the site to every lib/stock call that takes a location', () => {
  let checked = 0;
  for (const rel of SCREENS) {
    const calls = stockCalls(rel);
    assert.ok(calls.length > 0, `${rel}: found its stock calls`);
    for (const c of calls) {
      const arg = c.args[c.idx];
      assert.ok(arg !== undefined && arg !== '' && !/^(null|undefined)$/.test(arg),
        `${rel}:${c.line} ${c.fn}(${c.args.join(', ')}) passes no location (argument ${c.idx + 1})`);
      checked += 1;
    }
  }
  assert.ok(checked > 80, `${checked} calls checked`);
});

test('the scanner catches what v5.11.84 got wrong (it would fail main)', () => {
  // the two calls the map names (8.2 item 5): Batches completed at the signed in venue, and Stock
  // reports' Production tab read the signed in venue's batches
  const lib = locationParams(path.join(SRC, 'lib/stock/production.js'));
  assert.equal(lib.get('completePlannedBatch'), 2);
  assert.equal(lib.get('fetchBatches'), 0);
  assert.equal(lib.get('ensureTodaysPlannedBatches'), 0);
  assert.equal(lib.get('produceBatch'), 1);
  assert.equal(lib.get('previewBatch'), 3);
  const old = splitTop("completing.id, Number(actualIn)");
  assert.equal(old[2], undefined, 'completePlannedBatch(completing.id, Number(actualIn)) has no location');
  assert.equal(splitTop('null, 500')[0], 'null');
  const batches = stockCalls('backoffice/sections/produce/BatchesSite.jsx');
  assert.ok(batches.some((c) => c.fn === 'completePlannedBatch' && c.args[2] === 'loc'));
  const reports = stockCalls('backoffice/sections/StockReports.jsx');
  assert.ok(reports.some((c) => c.fn === 'fetchBatches' && c.args[0] === 'locId || null'));
});

test('each screen takes { siteId = null } and starts from it', () => {
  const starts = {
    'backoffice/sections/StockCounts.jsx': /export default function StockCounts\(\{ orgCtx = null, siteId = null \}\)/,
    'backoffice/sections/StockTransfers.jsx': /export default function StockTransfers\(\{ orgCtx = null, siteId = null \}\)/,
    'backoffice/sections/StockAreas.jsx': /export default function StockAreas\(\{ orgCtx = null, siteId = null \}\)/,
    'backoffice/sections/Wastage.jsx': /export default function Wastage\(\{ siteId = null \} = \{\}\)/,
    'backoffice/sections/StockReports.jsx': /export default function StockReports\(\{ siteId = null \} = \{\}\)/,
    // v5.11.96 (Drop 3, contract 3.2): the pad also takes orgCtx; the three moved screens keep their signature, renamed
    'backoffice/sections/OrderPad.jsx': /export default function OrderPad\(\{ siteId = null, orgCtx = null \} = \{\}\)/,
    'backoffice/sections/purchasing/PurchaseOrdersSite.jsx': /export default function PurchaseOrdersSite\(\{ siteId = null, start = null, onBack = null \} = \{\}\)/,
    'backoffice/sections/purchasing/InvoicesSite.jsx': /export default function InvoicesSite\(\{ siteId = null, inTab = false, from = null, onPosted = null \} = \{\}\)/,
    'backoffice/sections/purchasing/PriceChangesSite.jsx': /export default function PriceChangesSite\(\{ siteId = null, inTab = false \} = \{\}\)/,
    'backoffice/sections/produce/RecipesSite.jsx': /export default function RecipesSite\(\{ siteId = null \} = \{\}\)/,
    'backoffice/sections/produce/BatchesSite.jsx': /export default function BatchesSite\(\{ siteId = null(?:, loadHow = null, howWho = null(?:, onSetMadeHere = null)?)? \} = \{\}\)/,
  };
  for (const [rel, sig] of Object.entries(starts)) {
    const src = readAbs(path.join(SRC, rel));
    assert.match(src, sig, rel);
    assert.ok(src.includes('useState(siteId || getActiveLocationSync())'), `${rel}: starts from the site`);
    assert.doesNotMatch(src, /useState\(getActiveLocationSync\(\)\)/, `${rel}: no start from the signed in venue alone`);
  }
  const batches = readAbs(path.join(SRC, 'backoffice/sections/produce/BatchesSite.jsx'));
  assert.equal((batches.match(/siteId \|\| getActiveLocationSync\(\)/g) || []).length, 4, 'all three reads and the completion');
  assert.doesNotMatch(batches, /const loc = getActiveLocationSync\(\)/);
  const waste = readAbs(path.join(SRC, 'components/PosWasteModal.jsx'));
  assert.match(waste, /const loc = locationId \|\| getActiveLocationSync\(\) \|\| null;/, 'the site first; the till passes its own venue');
  assert.match(readAbs(path.join(SRC, 'backoffice/sections/Wastage.jsx')), /<PosWasteModal open=\{showProductWaste\}[^\n]*locationId=\{locId\}/);
});

test('the store slice rule: another site\'s menu and tax rates are its own, never the store\'s', () => {
  for (const rel of ['backoffice/sections/purchasing/InvoicesSite.jsx', 'backoffice/sections/purchasing/PurchaseOrdersSite.jsx', 'backoffice/sections/produce/RecipesSite.jsx', 'backoffice/sections/StockReports.jsx', 'components/PosWasteModal.jsx']) {
    const src = stripComments(readAbs(path.join(SRC, rel)));
    assert.match(src, /useSiteStockContext\((siteId|loc)\)/, rel);
    assert.doesNotMatch(src, /useStore\(s => s\.(taxRates|menuItems)\)/, `${rel}: no store slice read directly`);
  }
  const ctx = readAbs(path.join(SRC, 'lib/stock/siteContext.js'));
  assert.match(ctx, /const foreign = isForeignSite\(siteId, getActiveLocationSync\(\)\);/);
  assert.match(ctx, /if \(!foreign\) return \{ menuItems: storeMenu \|\| \[\], taxRates: storeRates \|\| \[\], loading: false, error: null, foreign: false \};/, 'the signed in venue: the store, as today, no read');
  assert.match(ctx, /from\('tax_rates'\)\.select\(TAX_COLS\)\.eq\('location_id', id\)\.order\('id'\)\.limit\(1000\)/);
  assert.match(ctx, /from\('menu_items'\)[\s\S]{0,120}\.eq\('location_id', id\)\.eq\('archived', false\)\.order\('id'\)/);
});

// ── 2. one site companies: the screens are main's text once the inert Drop 1 edits are undone ────
// [file, sha256 of main f1a8f397, [[now, main, times]]]
const LOC = 'useState(siteId || getActiveLocationSync())';
const LOC_MAIN = 'useState(getActiveLocationSync())';
const IDENTITY = [
  ['backoffice/sections/StockTransfers.jsx', [
    ['// v5.11.89 (multi site stock Drop 1): siteId is the picker\'s site (the signed in venue for a one site company).\nexport default function StockTransfers({ orgCtx = null, siteId = null }) {', 'export default function StockTransfers({ orgCtx = null }) {'],
    [LOC, LOC_MAIN],
  ]],
  ['backoffice/sections/StockAreas.jsx', [
    ['// v5.11.89 (multi site stock Drop 1): siteId is the picker\'s site (the signed in venue for a one site company).\nexport default function StockAreas({ orgCtx = null, siteId = null }) {', 'export default function StockAreas({ orgCtx = null }) {'],
    [LOC, LOC_MAIN],
  ]],
  ['backoffice/sections/PriceChanges.jsx', [
    ['// v5.11.89 (multi site stock Drop 1): siteId is the picker\'s site (the signed in venue for a one site company).\nexport default function PriceChanges({ siteId = null } = {}) {', 'export default function PriceChanges() {'],
    [LOC, LOC_MAIN],
    // v5.11.92 (Drop 4a, contract 2.4): "See the report" renders nothing for a one site company (canOpenReports false)
    ['import { PageHeader, Tag } from \'./reports/reportKit\';\n// v5.11.92 (multi site stock Drop 4a, contract 2.4): "See the report" opens Reports > Stock and GP > Price paid and price changes.\nimport { useStockScope } from \'../StockScope\';', 'import { PageHeader, Tag } from \'./reports/reportKit\';'],
    ['  const { openReport, canOpenReports } = useStockScope();\n', ''],
    ['delivery and invoice.">\n        {canOpenReports && locId && (\n          <button type="button" onClick={() => openReport({ report: \'stock_prices\', sites: { kind: \'sites\', ids: [locId] }, period: \'last-week\' })}\n            style={{ background: \'transparent\', border: \'none\', padding: 0, color: \'var(--acc)\', fontSize: 13, fontWeight: 700, cursor: \'pointer\', fontFamily: \'inherit\' }}>See the report</button>\n        )}\n      </PageHeader>', 'delivery and invoice." />'],
  ]],
  ['backoffice/sections/Wastage.jsx', [
    ['// v5.11.89 (multi site stock Drop 1): siteId is the picker\'s site (the signed in venue for a one site company).\nexport default function Wastage({ siteId = null } = {}) {', 'export default function Wastage() {'],
    [LOC, LOC_MAIN],
    // the modal resolved the signed in venue itself; it is handed the same venue now
    [' locationId={locId} showToast={showToast} />', ' showToast={showToast} />'],
    // v5.11.92 (Drop 4a, contract 2.4): "See the report" renders nothing for a one site company (canOpenReports false).
    // Its useStockScope import is Drop 3's (marked d3 multi, so the Drop 3 undo above already took it out).
    ['  const { openReport, canOpenReports } = useStockScope();\n', ''],
    ['      {/* v5.11.92 (Drop 4a, contract 2.4): the link renders nothing for a one site company (canOpenReports false), so its HTML is today\'s. */}\n      {canOpenReports && locId && (\n        <button type="button" onClick={() => openReport({ report: \'stock_waste\', sites: { kind: \'sites\', ids: [locId] }, period: \'last-week\' })}\n          style={{ background: \'transparent\', border: \'none\', padding: \'0 0 6px\', color: \'var(--acc)\', fontSize: 13, fontWeight: 700, cursor: \'pointer\', fontFamily: \'inherit\' }}>See the report</button>\n      )}\n', ''],
  ]],
  ['backoffice/sections/StockCounts.jsx', [
    // v5.11.92 (Drop 4a, contract 2.4) first, so the Drop 1 takeOpenNew line below is there to undo: the
    // "See the gap report" link renders nothing for a one site company (canOpenReports false)
    ['  // v5.11.92 (Drop 4a, contract 2.4): an approved count links to Reports > Stock and GP > Theoretical against actual.\n  const { takeOpenNew, openReport, canOpenReports } = useStockScope();\n', '  const { takeOpenNew } = useStockScope();\n'],
    ['            {approved && canOpenReports && locId && (\n              <button type="button" onClick={() => openReport({ report: \'stock_gap\', sites: { kind: \'sites\', ids: [locId] }, period: \'between-counts\' })}\n                style={{ background: \'transparent\', border: \'none\', padding: 0, color: \'var(--acc)\', fontSize: 12, fontWeight: 700, cursor: \'pointer\', fontFamily: \'inherit\' }}>See the gap report</button>\n            )}\n', ''],
    ['import StockItemPicker from \'../../components/StockItemPicker\';\nimport { useStockScope } from \'../StockScope\';', 'import StockItemPicker from \'../../components/StockItemPicker\';'],
    ['// v5.11.89 (multi site stock Drop 1): siteId is the picker\'s site (always the signed in venue for a\n// one site company); "Start a count" on Stock items opens the new count panel once (takeOpenNew).\nexport default function StockCounts({ orgCtx = null, siteId = null }) {', 'export default function StockCounts({ orgCtx = null }) {'],
    ['  const { takeOpenNew } = useStockScope();\n', ''],
    [LOC, LOC_MAIN],
    // takeOpenNew answers false unless Stock items' "Start a count" asked (never in a one site company)
    ['\n  // "Start a count" from Stock items: the new count panel opens once, on this site.\n  // eslint-disable-next-line react-hooks/exhaustive-deps\n  useEffect(() => { if (takeOpenNew(\'stock-counts\')) setTimeout(() => setStarting(true), 0); }, []);', ''],
  ]],
  ['backoffice/sections/Invoices.jsx', [
    ['\nimport { useSiteStockContext } from \'../../lib/stock/siteContext\';', ''],
    ['// v5.11.89 (multi site stock Drop 1): siteId is the picker\'s site (the signed in venue for a one site\n// company). Another site\'s invoice is worked out on THAT site\'s tax rates (siteContext.js), never the\n// signed in venue\'s: their ids never match and every line would post at 0% VAT.\nexport default function Invoices({ siteId = null } = {}) {', 'export default function Invoices() {'],
    ['  const { taxRates } = useSiteStockContext(siteId);', '  const taxRates = useStore(s => s.taxRates) || [];'],
    [LOC, LOC_MAIN],
    // scanInvoice resolved the signed in venue when handed nothing: the same venue
    ['await scanInvoice(b64, f.type, locId);', 'await scanInvoice(b64, f.type);'],
  ]],
  ['backoffice/sections/PurchaseOrders.jsx', [
    ['\nimport { useSiteStockContext } from \'../../lib/stock/siteContext\';', ''],
    ['// v5.11.89 (multi site stock Drop 1): siteId is the picker\'s site (the signed in venue for a one site\n// company). Another site\'s order is worked out on THAT site\'s tax rates (siteContext.js).\nexport default function PurchaseOrders({ siteId = null } = {}) {', 'export default function PurchaseOrders() {'],
    ['  const { taxRates } = useSiteStockContext(siteId);', '  const taxRates = useStore(s => s.taxRates) || [];'],
    [LOC, LOC_MAIN],
  ]],
  ['backoffice/sections/StockReports.jsx', [
    ['import { getActiveLocationSync, getLocationId } from \'../../lib/supabase\';', 'import { useStore } from \'../../store\';\nimport { getActiveLocationSync, getLocationId } from \'../../lib/supabase\';'],
    ['\nimport { useSiteStockContext } from \'../../lib/stock/siteContext\';', ''],
    ['// v5.11.89 (multi site stock Drop 1): siteId is the picker\'s site (the signed in venue for a one site\n// company). Another site\'s menu and tax rates are that site\'s own (siteContext.js), never the store\'s.\nexport default function StockReports({ siteId = null } = {}) {\n  const { menuItems, taxRates } = useSiteStockContext(siteId);',
      'export default function StockReports() {\n  const menuItems = useStore(s => s.menuItems) || [];\n  const taxRates = useStore(s => s.taxRates) || [];'],
    [LOC, LOC_MAIN],
    [' locId={locId}/>}', '/>}'],
    ['function ProductionReport({ itemName, venueTz, locId = null }) {', 'function ProductionReport({ itemName, venueTz }) {'],
    // the signed in venue is what fetchBatches(null) resolved to
    ['  // v5.11.89: the batches of the screen\'s site (it read the signed in venue whatever the picker said)\n  useEffect(() => {\n    fetchBatches(locId || null, 500).then(({ data }) => setBatches(data || []));\n  }, [locId]);',
      '  useEffect(() => {\n    fetchBatches(null, 500).then(({ data }) => setBatches(data || []));\n  }, []);'],
    // v5.11.93 (multi site stock Drop 2): Recipe GP's plate costs come from the database (the same
    // maths, stock_plate_costs); before the migration the read says needsUpdate and today's path runs
    ['\nimport { stockApi } from \'../../lib/stock/stockApi\';\nimport { readPlateCostMap } from \'../../lib/stock/plateCostsRead\';', ''],
    ['\n  const [plateCosts, setPlateCosts] = useState(null);   // v5.11.93: { data: Map, needsUpdate, error } from stock_plate_costs', ''],
    ['c, sup, pc] = await Promise.all([', 'c, sup] = await Promise.all(['],
    ['\n      readPlateCostMap(stockApi, loc),   // v5.11.93 (Drop 2): the database\'s plate costs for Recipe GP', ''],
    ['setSuppliers(sup?.data || []); setPlateCosts(pc); setLoading(false);', 'setSuppliers(sup?.data || []); setLoading(false);'],
    [' taxRates={taxRates} plateCosts={plateCosts}/>}', ' taxRates={taxRates}/>}'],
    ['// v5.11.93 (multi site stock Drop 2, contract 3.1): the plate cost of a linked recipe is the\n// database\'s (stock_plate_costs, the same figure the drainer and the recipe screens use). Today\'s\n// maths run only before the migration (needsUpdate). A read that failed shows no cost, never a wrong one.\nconst plateCostOf = (pc, r, ctx) => {\n  if (!pc || pc.needsUpdate) { const c = costRecipeWith(r, ctx); return c?.error ? null : c.totalCost; }\n  if (!pc.data || !r.menuItemId) return null;\n  return pc.data.get(String(r.menuItemId)) ?? null;\n};\nfunction RecipeGP({ recipes, ctx, menuItems, taxRates = [], plateCosts = null }) {', 'function RecipeGP({ recipes, ctx, menuItems, taxRates = [] }) {'],
    ['    const plate = plateCostOf(plateCosts, r, ctx);\n', '    const c = costRecipeWith(r, ctx);\n    const plate = c?.error ? null : c.totalCost;\n'],
    ['  }), [recipes, ctx, byId, netSell, variantParentIds, plateCosts]);', '  }), [recipes, ctx, byId, netSell, variantParentIds]);'],
    ['      {plateCosts?.error && !plateCosts.needsUpdate && <Callout>Could not read plate costs from the database ({plateCosts.error.message}). Reload to try again.</Callout>}\n', ''],
  ]],
  // v5.11.93 (Drop 2): today's Batches.jsx lives in produce/BatchesSite.jsx; the move edits are undone first
  ['backoffice/sections/produce/BatchesSite.jsx', [
    // gap C: the made to order lines of New batch and the queue are undone first (props of the multi site
    // screen only; the batch itself is refused in lib/stock/production.js). BatchesSite is in
    // RESKINNED_5_12_248, so these are kept for the record and not checked byte for byte.
    ['import { blockedByHow, howNote, TO_ORDER_TAG, TO_ORDER_QUEUE } from \'../../../lib/stock/batchHowRules\';\n', ''],
    ['// loadHow (multi site companies only, from BatchesSiteHow.jsx): reads how this site gets each made item, so\n// New batch and the queue say a made to order item cannot be batched here, before anything is pressed.\n// howWho ({ canChange, editors }) says who can change it. Left out, the screen is exactly what it was.\n// Every company is guarded where it counts: lib/stock/production.js refuses the batch itself (gap C).\nexport default function BatchesSite({ siteId = null, loadHow = null, howWho = null } = {}) {', 'export default function BatchesSite({ siteId = null } = {}) {'],
    ['  const [modes, setModes] = useState({});   // site item id to bought | batches | to_order\n', ''],
    ['    const made = (recs || []).filter(r => r.recipeType !== \'MENU\' && r.outputItemId);\n    // how this site gets each made item is read BEFORE the recipes show, so New batch is never live\n    // for a made to order item while the read is still on its way\n    let m = null;\n    if (typeof loadHow === \'function\') {\n      try { m = (await loadHow(loc, made.map(r => r.outputItemId))) || {}; } catch { m = {}; }\n    }\n    setRecipes(made);\n    if (m) setModes(m);\n', '    setRecipes((recs || []).filter(r => r.recipeType !== \'MENU\' && r.outputItemId));\n'],
    ['  }, [locId, loadHow]);', '  }, [locId]);'],
    ['  // made to order at this site: no batch can be logged (a sale takes the ingredients); bought in: allowed, one line\n  const blocked = blockedByHow(recipe, modes);\n  const how = howNote(recipe, modes, recipe ? itemName(recipe.outputItemId) : \'\', howWho || {});\n', ''],
    ['    if (blocked) { showToast?.(how?.words || \'This item is made to order here, so a batch cannot be logged.\', \'error\'); return; }\n', ''],
    ['{blockedByHow(r, modes) ? TO_ORDER_TAG : \'\'}</option>', '</option>'],
    ['            {how && (\n              <div role="status" style={{ marginTop: 12, fontSize:16, color: how.tone === \'warn\' ? \'var(--amb,#e8a020)\' : \'var(--t3)\' }}>{how.words}</div>\n            )}\n\n            {recipe && plan && !plan.error && !blocked && (', '            {recipe && plan && !plan.error && ('],
    [' || blocked}>', '}>'],
    ['            {b.status === \'PLANNED\' && blockedByHow({ outputItemId: b.outputItemId }, modes)\n              ? <span style={{ color: \'var(--amb,#e8a020)\', fontSize:15 }}>{TO_ORDER_QUEUE}</span>\n              : b.status === \'PLANNED\'\n', '            {b.status === \'PLANNED\'\n'],
    ['export default function BatchesSite({ siteId = null } = {}) {', 'export default function Batches({ siteId = null } = {}) {'],
    ['from \'../reports/reportKit\'', 'from \'./reports/reportKit\''],
    ['from \'../../../', 'from \'../../', 9],
    ['// v5.11.89 (multi site stock Drop 1): siteId is the picker\'s site (always the signed in venue for a one\n// site company). All three reads and every production call name it, so a batch completed with the\n// picker on another site is found and posted THERE (completePlannedBatch read the signed in venue).\nexport default function Batches({ siteId = null } = {}) {', 'export default function Batches() {'],
    ['const loc = siteId || getActiveLocationSync() || await getLocationId().catch(() => null);\n    if (!loc) return;', 'const loc = getActiveLocationSync() || await getLocationId().catch(() => null);\n    if (!loc) return;'],
    ['  // eslint-disable-next-line react-hooks/set-state-in-effect, react-hooks/exhaustive-deps\n  useEffect(() => { loadQueue(); }, []);', '  // eslint-disable-next-line react-hooks/set-state-in-effect\n  useEffect(() => { loadQueue(); }, []);'],
    // completePlannedBatch resolved the signed in venue when handed nothing: the same venue
    ['    const loc = siteId || getActiveLocationSync() || await getLocationId().catch(() => null);\n    const { error } = await completePlannedBatch(completing.id, Number(actualIn), loc);', '    const { error } = await completePlannedBatch(completing.id, Number(actualIn));'],
    ['      const loc = siteId || getActiveLocationSync() || await getLocationId().catch(() => null);\n      if (!loc || isMock || !supabase) return;', '      const loc = getActiveLocationSync() || await getLocationId().catch(() => null);\n      if (!loc || isMock || !supabase) return;'],
    ['      setNeeded(out);\n    })();\n  }, [siteId]);', '      setNeeded(out);\n    })();\n  }, []);'],
    [LOC, LOC_MAIN],
  ]],
  ['backoffice/sections/OrderPad.jsx', [
    ['\nimport { useStockScope } from \'../StockScope\';\nimport { stockApi } from \'../../lib/stock/stockApi\';\nimport { pausedMap, pauseWords, pausedLineWords } from \'../../lib/stock/pauseRules\';', ''],
    ['// v5.11.89 (multi site stock Drop 1, map 4.3): nothing is paused until the read says so.\nconst NO_PAUSES = new Map();\n\n// v5.11.89: siteId is the picker\'s site (always the signed in venue for a one site company). In a\n// multi site company the pad reads which items are paused at that site today (stock_paused_items):\n// a paused line is grey with its words, never suggested, and Create orders refuses it. One site\n// companies make no extra call and see exactly today\'s pad.\nexport default function OrderPad({ siteId = null } = {}) {', 'export default function OrderPad() {'],
    ['  const { multi, siteName } = useStockScope();\n', ''],
    [LOC, LOC_MAIN],
    ['  const [paused, setPaused] = useState(NO_PAUSES);         // site item id -> { everywhere, until }\n  const [pauseUnknown, setPauseUnknown] = useState(false); // the read failed: orders wait\n', ''],
    // multi is false: no call, paused stays empty
    ['    // v5.11.89 (Drop 1): what is paused at this site today. Multi site companies only (a database\n    // before Drop 1 has no pause, so nothing is paused); a failed read holds the orders back.\n    if (multi && loc) {\n      const pr = await stockApi.pausedItems(loc);\n      setPaused(pr.error ? NO_PAUSES : pausedMap(pr.data?.rows));\n      setPauseUnknown(!!pr.error && !pr.needsUpdate);\n    }\n', ''],
    ['  }, [locId, showToast, multi]);', '  }, [locId, showToast]);'],
    // nothing paused: suggestPacks runs for every line, exactly as before
    ['    // v5.11.89 (Drop 1): an item paused here today is never suggested: nothing is worked out for it.\n    const pz = paused.get(it.id) || null;\n    const sug = pz\n      ? { needBase: 0, suggestedPacks: 0, covered: false, effCover: (Number(coverDays) || 0) + (Number(safetyDays) || 0), hasShape: false }\n      : suggestPacks(', '    const sug = suggestPacks('],
    [', covered: sug.covered, paused: pz };', ', covered: sug.covered };'],
    [', supById, venueTz, paused]);', ', supById, venueTz]);'],
    ['    // v5.11.89 (Drop 1): a line of an item paused here today is refused, naming it.\n    const pausedLines = Object.values(basket).flat().filter(({ r }) => r.paused);\n    if (pausedLines.length) { showToast?.(pausedLines.map(({ r }) => pausedLineWords(r.it.name, r.paused, siteName(locId))).join(\' \'), \'error\'); return; }\n    if (pauseUnknown) { showToast?.(\'Could not check which items are paused here. Reload to try again.\', \'error\'); return; }\n', ''],
    // r.paused is null on every row: the same style, no words, the input enabled
    ['style={r.paused ? { color: \'var(--t4)\' } : { color: \'var(--t1)\' }}', 'style={{ color: \'var(--t1)\' }}'],
    ['{r.paused && <div style={{ fontSize: 11, fontWeight: 600, color: \'var(--amber, #F5A623)\', marginTop: 3 }}>{pauseWords({ siteName: siteName(locId), everywhere: r.paused.everywhere, until: r.paused.until })}</div>}', ''],
    [' disabled={!!r.paused} placeholder="0"', ' placeholder="0"'],
  ]],
  // v5.11.93 (Drop 2): today's Recipes.jsx lives in produce/RecipesSite.jsx with the RecipeFactsLine import
  // and render line (the read only allergen line and Checked button, map 4.5); the move edits are undone first
  ['backoffice/sections/produce/RecipesSite.jsx', [
    ['                {draft.id && <RecipeFactsLine siteId={locId} recipeId={draft.id} menuItemId={draft.recipeType === \'MENU\' ? draft.menuItemId : null} />}\n', ''],
    ['import RecipeFactsLine from \'./RecipeFactsLine\';\n', ''],
    ['export default function RecipesSite({ siteId = null } = {}) {', 'export default function Recipes({ siteId = null } = {}) {'],
    ['from \'../../StockScope\'', 'from \'../StockScope\''],
    ['from \'../stock/LockLine\'', 'from \'./stock/LockLine\''],
    ['from \'../reports/reportKit\'', 'from \'./reports/reportKit\''],
    ['from \'../../../', 'from \'../../', 12], // 5.12.43: plus the ServOSIcons import
    ['\nimport { useSiteStockContext } from \'../../lib/stock/siteContext\';\nimport { useStockScope } from \'../StockScope\';\nimport LockLine from \'./stock/LockLine\';', ''],
    ['function UnitSelect({ value, onChange, width = 110, disabled = false }) {', 'function UnitSelect({ value, onChange, width = 110 }) {'],
    [' disabled={disabled} style={{ ...field, width, ...(disabled ? { opacity: 0.55 } : {}) }}>', ' style={{ ...field, width }}>'],
    ['// v5.11.89 (multi site stock Drop 1): siteId is the picker\'s site (always the signed in venue for a one\n// site company, which sees exactly today\'s screen). Another site\'s menu and tax rates are its own\n// (siteContext.js), so a recipe is linked to a product that sells THERE. In a multi site company a\n// login without company rights in Produce sees the recipe read only under the lock line: the\n// database refuses those saves from Drop 1 (map 5.1), so no control looks editable.\nexport default function Recipes({ siteId = null } = {}) {', 'export default function Recipes() {'],
    ['  const { menuItems, taxRates } = useSiteStockContext(siteId);\n  const sc = useStockScope();\n  const locked = sc.multi && !sc.canEditCompany(\'produce\');', '  const menuItems = useStore(s => s.menuItems) || [];\n  const taxRates = useStore(s => s.taxRates) || [];'],
    [LOC, LOC_MAIN],
    // locked is false in a one site company: every guard, attribute and style below is inert
    ['    if (locked) return;\n', ''],
    ['if (!draft?.id || locked) return;', 'if (!draft?.id) return;'],
    ['\n        {locked && <div style={{ marginBottom: 14 }}><LockLine entity={draft?.id ? \'recipe\' : null} id={draft?.id || null} recordName={draft?.name || \'\'} /></div>}', ''],
    [' onPick={addLine} disabled={locked} />', ' onPick={addLine} />'],
    [' disabled={locked}', '', 14],
    [', ...(locked ? { opacity: 0.55, cursor: \'default\' } : {})', '', 4],
    ['style={locked ? { ...field, opacity: 0.55 } : field}', 'style={field}', 5],
    [', ...(locked ? { opacity: 0.55 } : {})', '', 3],
    ['disabled={saving || locked}', 'disabled={saving}'],
    ['function AppliesTo({ value, onChange, disabled = false }) {', 'function AppliesTo({ value, onChange }) {'],
    ['onClick={() => { if (!disabled) setOpen(o => !o); }} disabled={disabled} title=', 'onClick={() => setOpen(o => !o)} title='],
    ['function IngredientPicker({ items, onPick, disabled = false }) {', 'function IngredientPicker({ items, onPick }) {'],
    [' disabled={disabled} style={disabled ? { ...field, opacity: 0.55 } : field} />', ' style={field} />'],
  ]],
  ['components/PosWasteModal.jsx', [
    // 5.12.313: Waste at a US venue; undone here, so the pin below still holds
    ["\nimport { activeText } from '../lib/venueWords.js';   // 5.12.313: UK and US words", ''],
    ["activeText('This POS is not allowed to record waste. Re-pair the device or record it in Back Office, [[Wastage]].')", "'This POS is not allowed to record waste. Re-pair the device or record it in Back Office, Wastage.'"],
    ["activeText('This POS is not allowed to record waste. Re-pair the device or record it in Back Office → [[Wastage]]')", "'This POS is not allowed to record waste. Re-pair the device or record it in Back Office → Wastage'"],
    ['\nimport { useSiteStockContext } from \'../lib/stock/siteContext\';', ''],
    ['import { getActiveLocationSync } from \'../lib/supabase\';', 'import { useStore } from \'../store\';\nimport { getActiveLocationSync } from \'../lib/supabase\';'],
    ['// v5.11.89 (multi site stock Drop 1, map 4.18): the site comes first (Back Office Wastage passes the\n// picker\'s site); the till passes its own paired venue, which is also what it resolved before, so\n// nothing changes at the till. A site that is not the signed in venue lists ITS products\n// (siteContext.js), never the store\'s.\n', ''],
    ['  const loc = locationId || getActiveLocationSync() || null;\n  const { menuItems } = useSiteStockContext(loc);', '  const menuItems = useStore(s => s.menuItems) || [];\n  const loc = getActiveLocationSync() || locationId || null;'],
  ]],
];
// ── 5. Drop 3 (v5.11.96): the one site text of each Drop 3 screen, before the Drop 1 edits are undone ──
const D3_MARK = /\/\/ d3 multi|\{\/\* d3 multi \*\/\}/;
// a moved screen: paths one folder deeper and the new name (contract 3.2 edits 2 and 3), undone
// (the StockScope import is held aside while the other paths move up, so it reads '../StockScope' at the end:
// since Drop 4a the moved Price changes screen imports it)
const unmove = (name) => (t) => t.split(`function ${name}Site(`).join(`function ${name}(`).split("from '../../StockScope'").join('\u0001')
  .split("from '../../../").join('\u0000').split("from '../").join("from './").split('\u0000').join("from '../../").split('\u0001').join("from '../StockScope'");
const D3 = {
  'backoffice/sections/StockCounts.jsx': { strip: true, pairs: [
    ["    const { data, error } = await createCount({ name, countType: type, areaIds, supplierId, itemIds, startedByName, items, tz: venueTz, planId: sc.multi ? planFor(type) : null }, locId);",
     "    const { data, error } = await createCount({ name, countType: type, areaIds, supplierId, itemIds, startedByName, items, tz: venueTz }, locId);"],
    ["          loginName={loginName} onStart={startWithScope} onCancel={() => setStarting(false)} templates={sc.multi ? templates : null} onTemplate={startFromTemplate} />",
     "          loginName={loginName} onStart={startWithScope} onCancel={() => setStarting(false)} />"],
    ["function NewCountPanel({ areas, suppliers, items, holdings, venueTz, busy, loginName, onStart, onCancel, templates = null, onTemplate = null }) {",
     "function NewCountPanel({ areas, suppliers, items, holdings, venueTz, busy, loginName, onStart, onCancel }) {"],
  ] },
  'backoffice/sections/Wastage.jsx': { strip: true, pairs: [
    ["import { useState, useEffect, useMemo, useCallback, useRef } from 'react';",
     "import { useState, useEffect, useMemo, useCallback } from 'react';"],
    ["    const { error, training, pin: pinState } = await logWaste({ inventoryItemId: row.item.id, qty: row.qty, unit: row.unit, reason: reasonNow, note: row.note, pin: pinNow.current }, locId);",
     "    const { error, training } = await logWaste({ inventoryItemId: row.item.id, qty: row.qty, unit: row.unit, reason: row.reason, note: row.note }, locId);"],
    ["    setRow({ item: null, qty: '', unit: 'each', reason: startReason(reasons), note: '' });",
     "    setRow({ item: null, qty: '', unit: 'each', reason: WASTE_REASONS[0], note: '' });"],
    ["              <select value={reasonNow} onChange={e => setRow(r => ({ ...r, reason: e.target.value }))} style={{ ...field, width: 160 }}>",
     "              <select value={row.reason} onChange={e => setRow(r => ({ ...r, reason: e.target.value }))} style={{ ...field, width: 160 }}>"],
    ["                {reasons.map(r => <option key={r} value={r}>{r}</option>)}",
     "                {WASTE_REASONS.map(r => <option key={r} value={r}>{r}</option>)}"],
  ] },
  'backoffice/sections/StockTransfers.jsx': { strip: true, pairs: [
    ["        <NewTransfer locId={locId} areas={liveAreas} items={items} itemsById={itemsById} suppliers={suppliers} holdings={holdings} venues={venues.venues} byName={byName} multi={sc.multi} onRequest={() => setView({ kind: 'request' })}",
     "        <NewTransfer locId={locId} areas={liveAreas} items={items} itemsById={itemsById} suppliers={suppliers} holdings={holdings} venues={venues.venues} byName={byName}"],
    ["            {(sc.multi ? transferFilters({ multi: true }) : TRANSFER_FILTERS).map(f => <button key={f.id} style={chip(filter === f.id)} onClick={() => setFilter(f.id)}>{f.label}</button>)}",
     "            {TRANSFER_FILTERS.map(f => <button key={f.id} style={chip(filter === f.id)} onClick={() => setFilter(f.id)}>{f.label}</button>)}"],
    ["                  <span style={{ fontSize: 11, fontWeight: 700, color: statusColor(t.status), whiteSpace: 'nowrap' }}>{attention ? 'Receive' : (sc.multi ? statusWords({ ...t, shortLines: s.short }, { multi: true }) : (TRANSFER_STATUS_WORDS[t.status] || t.status))}</span>",
     "                  <span style={{ fontSize: 11, fontWeight: 700, color: statusColor(t.status), whiteSpace: 'nowrap' }}>{attention ? 'Receive' : (TRANSFER_STATUS_WORDS[t.status] || t.status)}</span>"],
    ["function NewTransfer({ locId, areas, items, itemsById, suppliers, holdings, venues, byName, onDone, onError, multi = false, onRequest = null }) {",
     "function NewTransfer({ locId, areas, items, itemsById, suppliers, holdings, venues, byName, onDone, onError }) {"],
    ["          <span style={{ fontSize: 12, fontWeight: 700, color: statusColor(t.status) }}>{sc.multi ? statusWords(t, { multi: true }) : (TRANSFER_STATUS_WORDS[t.status] || t.status)}</span>",
     "          <span style={{ fontSize: 12, fontWeight: 700, color: statusColor(t.status) }}>{TRANSFER_STATUS_WORDS[t.status] || t.status}</span>"],
    ["                    <div style={{ fontSize: 11, color: 'var(--t3)' }}>{[l.skuSnapshot, l.dropped ? 'dropped' : receiving ? (l.matchedBy === 'sku' ? 'matched by SKU' : l.matchedBy === 'name' ? 'matched by name' : l.matchedBy === 'kept' ? 'matched' : l.matchedBy === 'company' ? 'matched by company item' : l.toInventoryItemId ? 'matched by hand' : (l.ambiguous?.length ? `${l.ambiguous.length} of your items match: pick one` : 'no match yet')) : null].filter(Boolean).join(' · ')}</div>",
     "                    <div style={{ fontSize: 11, color: 'var(--t3)' }}>{[l.skuSnapshot, l.dropped ? 'dropped' : receiving ? (l.matchedBy === 'sku' ? 'matched by SKU' : l.matchedBy === 'name' ? 'matched by name' : l.matchedBy === 'kept' ? 'matched' : l.toInventoryItemId ? 'matched by hand' : (l.ambiguous?.length ? `${l.ambiguous.length} of your items match: pick one` : 'no match yet')) : null].filter(Boolean).join(' · ')}</div>"],
  ] },
  'components/PosWasteModal.jsx': { strip: false, pairs: [
    ["import { useEffect, useMemo, useRef, useState } from 'react';",
     "import { useEffect, useMemo, useState } from 'react';"],
    ["import { useSiteStockContext } from '../lib/stock/siteContext';\n// v5.11.96 (multi site stock Drop 3, contract 3.3): the company's waste reasons (stock_waste_reasons,\n// the device branch at the till; today's list when the company has none or the database has no\n// Drop 3) and the manager PIN, asked for only when the database answers that the waste is over the\n// company's limit. No limit is set anywhere today, so the till's flow is unchanged.\nimport { useWasteReasons, startReason } from '../lib/stock/wasteReasons';\nimport { stockApi } from '../lib/stock/stockApi';\nimport ManagerPinPrompt from './ManagerPinPrompt';\n",
     "import { useSiteStockContext } from '../lib/stock/siteContext';\n"],
    ["  const [busy, setBusy] = useState(false);\n  const { reasons } = useWasteReasons(open ? loc : null, stockApi);\n  const reasonNow = reasons.includes(reason) ? reason : startReason(reasons, DEFAULT_REASON);\n  const pinNow = useRef(null);\n  const [pinAsk, setPinAsk] = useState(null);\n",
     "  const [busy, setBusy] = useState(false);\n"],
    ["const { error, training, tag: savedTag, pin: pinState } = await logMenuItemWaste({",
     "const { error, training, tag: savedTag } = await logMenuItemWaste({"],
    ["        reason: reasonNow, note: note.trim() || null, source: 'pos', pin: pinNow.current,\n",
     "        reason, note: note.trim() || null, source: 'pos',\n"],
    ["      setBusy(false);\n      pinNow.current = null;\n      // over the company's limit nothing was written: ask for a manager PIN, then send it again\n      if (pinState) { setPinAsk({ words: error?.message || '', error: pinState === 'needed' ? null : error?.message || null }); return; }\n      setPinAsk(null);\n",
     "      setBusy(false);\n"],
    ["<select value={reasonNow} onChange={e => setReason(e.target.value)} style={field}>\n                  {reasons.map(r => <option key={r} value={r}>{r}</option>)}",
     "<select value={reason} onChange={e => setReason(e.target.value)} style={field}>\n                  {WASTE_REASONS.map(r => <option key={r} value={r}>{r}</option>)}"],
    ["        {pinAsk && <ManagerPinPrompt words={pinAsk.words} error={pinAsk.error} busy={busy} onCancel={() => setPinAsk(null)} onPin={(pin) => { pinNow.current = pin; submit(); }} />}\n",
     ""],
  ] },
  'backoffice/sections/Invoices.jsx': { from: 'backoffice/sections/purchasing/InvoicesSite.jsx', undo: unmove('Invoices'), pairs: [] },
  'backoffice/sections/PriceChanges.jsx': { from: 'backoffice/sections/purchasing/PriceChangesSite.jsx', undo: unmove('PriceChanges'), pairs: [] },
};
// changed in place for multi site companies by web-purchasing; proven against main 4f15e759 there
const D3_ELSEWHERE = new Set(['backoffice/sections/OrderPad.jsx', 'backoffice/sections/PurchaseOrders.jsx']);
/** A screen's text with its Drop 3 edits undone (main 4f15e759's text for a one site company). */
// 5.12.57: the site money edits are put back first (fixtures/siteMoneyEdits.js): for a one site company
// the site's currency is the signed in venue's, so they change nothing it sees.
function drop3Undone(rel) {
  const d = D3[rel];
  if (!d) return undoSiteMoney(rel, readAbs(path.join(SRC, rel)));
  let text = undoSiteMoney(d.from || rel, readAbs(path.join(SRC, d.from || rel)));
  if (d.strip) text = text.split('\n').filter((l) => !D3_MARK.test(l)).join('\n');
  if (d.undo) text = d.undo(text);
  for (const [now, was] of d.pairs) {
    assert.equal(text.split(now).length - 1, 1, `${rel}: the Drop 3 line is there once: ${now.slice(0, 70)}`);
    text = text.replace(now, () => was);
  }
  return text;
}

// sha256 of each file on main (f1a8f397, v5.11.84), the text a one site company runs today.
// The two moved files are hashed from their first import line: their leading comment was rewritten by the move.
const BODY_ONLY = new Set(['backoffice/sections/produce/RecipesSite.jsx', 'backoffice/sections/produce/BatchesSite.jsx', 'backoffice/sections/Invoices.jsx', 'backoffice/sections/PriceChanges.jsx']);
const bodyOf = (rel, text) => (BODY_ONLY.has(rel) ? text.slice(text.search(/^import /m)) : text);
const MAIN_SHA = {
  'backoffice/sections/StockTransfers.jsx': 'dfacd4310789ca9e2f5f01a5c1ba94e24428f0ab1e394ed275a5089f001bf970',
  'backoffice/sections/StockAreas.jsx': 'f533a7cdf429dc85d9345664d64195724554993c9f1fa79d9653be946329d5c8',
  // v5.11.96 (Drop 3): moved whole into purchasing/ with a new leading comment, so hashed from the first import line
  // (the full file on f1a8f397 was 0f135b551349bb385ae13ec7d3d6ba293ef33810bfa7dc7b3618f19e328bb7e5)
  'backoffice/sections/PriceChanges.jsx': '4ad9f72203d17ba6c88d54de5443380a98a9d07088f86261354f80de962f4e36',
  // v5.11.99 (Reports align): the Wastage log values waste from the stock ledger for every company, so
  // the pin is that text (5.11.84's was 33e365b3...).
  'backoffice/sections/Wastage.jsx': '6a8def407a7d6caff38bb709a1cad974ad092c616ebf831430e0def626d79ed0',
  // 5.12.43: line icons for emoji (5.11.84's was 44a539c1...)
  'backoffice/sections/StockCounts.jsx': 'a5f3244734315a906f02f4829a7932bce7890cffed40f696f618d189da67bdbd',
  // v5.11.96 (Drop 3): moved whole into purchasing/, hashed from the first import line (full file was f18b04a253ad2845fcc2a94e061b12a9b30fda49f32e14824278313ef6a2513f)
  // 5.12.43: line icons for emoji (before: 71ed5e4a30aa8c2fc4b2938282eb3b480d616a3928a13e8131495ed36830a039)
  'backoffice/sections/Invoices.jsx': 'ff7bdad9522e6abaeb7071a8063723a835af5daa3df75053c0a93178b78ab1d4',   // 5.12.73: Xero marks for bills the job sent
  'backoffice/sections/PurchaseOrders.jsx': '5f5aaa8b6610886b3889e4c3e1dfaa9143fca50a3a7da645afaef61739dda6e7',
  // v5.11.99 (Reports align): the Recipe GP tab says its basis (menu price less plate cost, this venue only)
  // for every company, so the pin is that text (5.11.84's was 4d5ee256...).
  'backoffice/sections/StockReports.jsx': '2b4446f43840b31e688526da4cc6b38242381e0adc759a01df17cb377d53b149',
  'backoffice/sections/produce/BatchesSite.jsx': 'e1823ac578bc1964c1d77f8b9381273b84033fe408fe42bfc013705c6430d718',   // from the first import line (the moved file's comment is new)
  'backoffice/sections/OrderPad.jsx': '80255c600c51dde811b5bd2581cff78ad09219ca4d6c2c392203850601c3f9d3',
  // 5.12.43: line icons for emoji (before: b24f073d44369903c38f7a317da52f95d6ba94058f4b7c080ed8d27fefe34f87)
  'backoffice/sections/produce/RecipesSite.jsx': '390e3c9bbbf43791a46773a79cb0bfeea3ca9c33907b72030e6e42f62e2f1374',   // from the first import line (the moved file's comment is new)
  // v5.11.92: the drainer release changed this modal for every company (dish waste always goes
  // through stock_record_waste, no browser fallback), so the pin is that text, not 5.11.84's.
  // Waste by batch (14 Dec 2026): the pop up gains the Stock item path (a tub of a prep item wasted as 1
  // Batch) for EVERY company that runs stock, one site or many, so the pin is that text. It shows only
  // once the venue's stock reads answer (never on the first render), so the render proof below still holds.
  // Review fix (14 Dec 2026): the Stock item path holds a waste over on hand in another unit for a
  // second press (Record anyway); the menu path is unchanged. Waste by batch's own pin was 8195be8d.
  // Review round 3 (14 Dec 2026), the Stock item path only: a double tap never records a held waste,
  // with none on hand only a base unit looking figure is held, the logged message says the amount
  // once, a failed read never says 'No stock items found.'. The round 2 pin was 4c79b437.
  // Review round 4 (14 Dec 2026), the Stock item path only: the Unit starts on the item's base unit
  // (never a whole batch or case on one tap), a tap inside the 1.5 second gap says why nothing was
  // recorded. The round 3 pin was d588e9e2.
  // Review round 5 (15 Dec 2026), the Stock item path only: a failed batch size or unit bridge read keeps
  // the list and says the Unit list is short; the logged message says what logWaste booked. The round 4
  // pin was 68342abe.
  // Peter's decision (15 Dec 2026), the Stock item path only: an item made in house opens on Batch again,
  // and Record says what comes off stock ('Record 1 Batch, 384 fl oz'). The round 5 pin was 051c3268.
  // Review round 6 (15 Dec 2026), the Stock item path only: Record and the logged message say a unit by
  // the name the Unit list shows ('2 pints (UK)' at a US site). The pin before it was ee4733f6.
  // 5.12.195's pin (the waste refusal says POS, not till) was 9dce8fbd; before it e5969f61.
  'components/PosWasteModal.jsx': 'd4b132a158e72995f9084b0fbef41476c381bf2615a8afb490be28457e46b2e6',
};

test('one site companies: every edited screen is main\'s text once its inert Drop 1 edits are undone (sha256)', () => {
  for (const [rel, edits] of IDENTITY) {
    if (D3_ELSEWHERE.has(rel)) continue;   // proven in oneSiteIdentityPurchasing.test.js (checked below)
    if (RESKINNED_5_12_248.has(rel)) continue;   // the Inventory new look changed these on purpose
    let text = bodyOf(rel, drop3Undone(rel));
    for (const [now, main, times = 1] of edits) {
      const n = text.split(now).length - 1;
      assert.equal(n, times, `${rel}: "${now.slice(0, 70)}" is there ${times} time(s), found ${n}`);
      text = text.split(now).join(main);
    }
    assert.equal(sha(text), MAIN_SHA[rel], `${rel}: with the Drop 1 edits undone the file is main's, byte for byte`);
  }
});

// ── 3. the render proof: today's screen and the Drop 1 screen draw the same HTML ─────────────────
// Each screen's main text (rebuilt above, tied to main by its sha256) and today's file are compiled
// here (rolldown, as oneSiteIdentity.test.js does) with the database, the store and the venue clock
// replaced by quiet stand ins, and rendered for a one site company exactly as Back Office renders
// it: inside StockScopeProvider with a one site scope, through StockSiteGate, handed the signed in
// venue. The first render must be main's HTML byte for byte. Effects do not run here; the text proof
// above covers what they do.
import { createRequire, registerHooks } from 'node:module';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { undoSiteMoney } from '../fixtures/siteMoneyEdits.js';

const nodeRequire = createRequire(import.meta.url);
let transformSync = null;
try { ({ transformSync } = nodeRequire('rolldown/experimental')); } catch { transformSync = null; }

const SRC_URL = new URL('../../', import.meta.url);
const HOME = 'site-home';
// the store's own slices for the signed in venue (synthetic: the repo is public)
const STORE_STATE = `const STATE = { showToast: () => {}, locationConfig: null,
  menuItems: [{ id: 'm1', name: 'Test Burger', price: 9.5, category: 'Mains', archived: false }],
  taxRates: [{ id: 't1', name: 'VAT 20%', rate: 0.2, type: 'percent', active: true, isDefault: true }] };`;
const STUBBED_RENDER = ['store/index.js', 'lib/supabase.js', 'lib/saveHealth.js', 'lib/db.js', 'lib/xero.js', 'lib/cameraCapture.js'];
const SPECIAL_RENDER = {
  getActiveLocationSync: `() => '${HOME}'`,
  getLocationId: `async () => '${HOME}'`,
  getResolvedLocationIdSync: `() => '${HOME}'`,
  isBackOfficeMode: '() => true',
  isMock: 'false',
  supabase: 'null',
  staffSupabase: 'null',
  platformSupabase: 'null',
  LOCATION_ID: "'loc-demo'",
  useStore: '(sel) => (typeof sel === "function" ? sel(STATE) : STATE)',
};
const exportNamesOf = (text) => {
  const names = new Set();
  for (const m of text.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of text.matchAll(/^export\s*\{([^}]*)\}/gm)) for (const part of m[1].split(',')) { const n = part.trim().split(/\s+as\s+/).pop().trim(); if (n) names.add(n); }
  return [...names];
};
const stubOf = (file) => `${STORE_STATE}\n${exportNamesOf(readAbs(file)).map((n) => `export const ${n} = ${SPECIAL_RENDER[n] || '(...a) => Promise.resolve({ data: [], error: null })'};`).join('\n')}\nexport default {};\n`;
const MAIN_TEXT = new Map();   // virtual url -> main's text
const inSrcUrl = (u) => typeof u === 'string' && u.startsWith(SRC_URL.href);
const isFileUrl = (u) => { try { return fs.statSync(fileURLToPath(u)).isFile(); } catch { return false; } };
const compileJsx = (url, text) => {
  const t = text.replace(/import\.meta\.env/g, '({})');
  if (!url.split('?')[0].endsWith('.jsx')) return t;
  const out = transformSync(fileURLToPath(url.split('?')[0]), t, { jsx: { runtime: 'automatic' } });
  if (out.errors?.length) throw new Error(`${url}: ${out.errors.map((e) => e.message).join('; ')}`);
  return out.code;
};
if (transformSync) {
  registerHooks({
    resolve(specifier, context, next) {
      const parent = context.parentURL;
      if ((specifier.startsWith('./') || specifier.startsWith('../')) && (inSrcUrl(parent) || MAIN_TEXT.has(parent))) {
        const base = new URL(specifier, parent.split('?')[0]);
        // Drop 2: the allergen line under the recipe lines draws nothing until the database answers (and
        // nothing at all before the migration), so it is a stand in here, as oneSiteIdentityRecipes.test.js has it
        if (base.href === new URL('backoffice/sections/produce/RecipeFactsLine', SRC_URL).href) return { url: 'stub:facts-line', shortCircuit: true };
        for (const ext of ['', '.js', '.jsx', '/index.js', '/index.jsx']) {
          const u = new URL(base.href + ext);
          if (isFileUrl(u)) return { url: u.href, shortCircuit: true };
        }
      }
      if (MAIN_TEXT.has(specifier)) return { url: specifier, shortCircuit: true };
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url === 'stub:facts-line') return { format: 'module', source: 'export default function RecipeFactsLine() { return null; }', shortCircuit: true };
      if (MAIN_TEXT.has(url)) return { format: 'module', source: compileJsx(url, MAIN_TEXT.get(url)), shortCircuit: true };
      if (inSrcUrl(url)) {
        const file = fileURLToPath(url.split('?')[0]);
        const rel = url.split('?')[0].slice(SRC_URL.href.length);
        if (STUBBED_RENDER.includes(rel)) return { format: 'module', source: stubOf(file), shortCircuit: true };
        if (/\.(jsx|js)$/.test(file)) return { format: 'module', source: compileJsx(url, readAbs(file)), shortCircuit: true };
      }
      return next(url, context);
    },
  });
}

/** main's text of a screen: today's file with its listed Drop 1 edits undone (the sha256 above pins it). */
function mainTextOf(rel) {
  let text = bodyOf(rel, drop3Undone(rel));
  for (const [now, main] of IDENTITY.find(([r]) => r === rel)[1]) text = text.split(now).join(main);
  assert.equal(sha(text), MAIN_SHA[rel], `${rel}: main's text`);
  return text;
}

// v5.12.248: the Inventory pages Peter asked to be in the new look. Their one site text no longer
// matches main's old text on purpose, so the byte for byte and render proofs skip them.
const RESKINNED_5_12_248 = new Set(['backoffice/sections/StockCounts.jsx', 'backoffice/sections/StockTransfers.jsx', 'backoffice/sections/StockAreas.jsx', 'backoffice/sections/Wastage.jsx', 'backoffice/sections/StockOverview.jsx', 'backoffice/sections/Inventory.jsx', 'backoffice/sections/stock/items/StockItemsSplit.jsx',
  // v5.12.249: the Produce new look
  'backoffice/sections/produce/RecipesSite.jsx', 'backoffice/sections/produce/BatchesSite.jsx',
  // v5.12.251: the Purchasing new look
  'backoffice/sections/OrderPad.jsx', 'backoffice/sections/purchasing/InvoicesSite.jsx', 'backoffice/sections/purchasing/PriceChangesSite.jsx', 'backoffice/sections/purchasing/PurchaseOrdersSite.jsx', 'backoffice/sections/stock/suppliers/SuppliersSplit.jsx',
  // the routers that draw them
  'backoffice/sections/Invoices.jsx', 'backoffice/sections/PriceChanges.jsx',
  // v5.12.258: the Reports new look
  'backoffice/sections/StockReports.jsx']);
const RENDERED = [
  // [file, the props Back Office (or the till) passes on main]
  ['backoffice/sections/StockCounts.jsx', { orgCtx: null }],
  ['backoffice/sections/StockTransfers.jsx', { orgCtx: null }],
  ['backoffice/sections/StockAreas.jsx', { orgCtx: null }],
  ['backoffice/sections/Wastage.jsx', {}],
  ['backoffice/sections/StockReports.jsx', {}],
  // v5.11.96 (Drop 3): Order pad and Orders are drawn by oneSiteIdentityPurchasing.test.js (D3_ELSEWHERE)
  ['backoffice/sections/Invoices.jsx', {}],
  ['backoffice/sections/PriceChanges.jsx', {}],
  ['backoffice/sections/produce/RecipesSite.jsx', {}],
  ['backoffice/sections/produce/BatchesSite.jsx', {}],
];
// main's text of a moved file still imports from backoffice/sections/, so it is compiled from there
const MAIN_HOME = { 'backoffice/sections/produce/RecipesSite.jsx': 'backoffice/sections/__main_Recipes.jsx', 'backoffice/sections/produce/BatchesSite.jsx': 'backoffice/sections/__main_Batches.jsx' };

test('rendered: a one site company gets main\'s HTML on every edited screen, through the provider and the gate', { skip: transformSync ? false : 'rolldown is not installed here, so the JSX cannot be compiled (the sha256 proof above still holds)' }, async () => {
  const { StockScopeProvider, StockSiteGate } = await import(new URL('backoffice/StockScope.jsx', SRC_URL).href);
  const { oneSiteScope } = await import(new URL('lib/stock/siteScope.js', SRC_URL).href);
  const html = (el) => renderToStaticMarkup(el);
  const noop = () => {};
  const read = { ...oneSiteScope(HOME, { failed: false }), orgId: 'org-one', sites: [{ id: HOME, name: 'Test Site', status: 'active', currency: 'GBP', kind: 'restaurant' }] };
  const scopes = {
    'read from the database': read,
    'failed to read (today\'s screens)': oneSiteScope(HOME),
    'read, owner of the one site company': { ...read, level: 'all' },
  };
  const access = { role: 'manager', sections: ['inventory', 'produce', 'purchasing'] };
  let screens = 0;
  for (const [rel, props] of RENDERED) {
    if (RESKINNED_5_12_248.has(rel)) continue;   // the Inventory new look changed these on purpose
    const mainUrl = new URL(MAIN_HOME[rel] || rel.replace(/([^/]+)\.jsx$/, '__main_$1.jsx'), SRC_URL).href;
    MAIN_TEXT.set(mainUrl, mainTextOf(rel));
    const Main = (await import(mainUrl)).default;
    const Now = (await import(new URL(rel, SRC_URL).href)).default;
    const today = html(createElement(Main, props));
    assert.ok(today.length > 40, `${rel}: today's screen drew something`);
    assert.doesNotMatch(today, /All sites|Your site only|This screen works one site at a time|Set by head office/, `${rel}: no multi site words today`);
    // a screen alone (no provider), as before and with the signed in venue
    assert.equal(html(createElement(Now, props)), today, `${rel}: alone`);
    assert.equal(html(createElement(Now, { ...props, siteId: HOME })), today, `${rel}: alone, handed the signed in venue`);
    for (const [what, scope] of Object.entries(scopes)) {
      const value = { scope, choice: null, setChoice: noop, access, userId: 'user-1', go: noop, reload: noop };
      const shell = createElement(StockScopeProvider, { value },
        createElement(StockSiteGate, { oneSiteId: HOME }, (id) => createElement(Now, { ...props, siteId: id })));
      assert.equal(html(shell), today, `${rel}: as Back Office renders it, scope ${what}`);
    }
    screens += 1;
  }
  assert.equal(screens, RENDERED.filter(([rel]) => !RESKINNED_5_12_248.has(rel)).length);   // 9 before the 5.12.248 new look
  // the harness draws the live code: a multi site login without company rights in Produce sees the
  // Recipes lock line, which today's screen never had
  const multi = { ...read, multi: true, level: 'sites', editors: ['Test Owner'], sites: [read.sites[0], { id: 'site-two', name: 'Second Site', status: 'active' }] };
  const Recipes = (await import(new URL('backoffice/sections/produce/RecipesSite.jsx', SRC_URL).href)).default;
  const locked = html(createElement(StockScopeProvider, { value: { scope: multi, choice: { kind: 'site', id: HOME }, setChoice: noop, access, userId: 'user-1', go: noop, reload: noop } },
    createElement(StockSiteGate, { oneSiteId: HOME }, (id) => createElement(Recipes, { siteId: id }))));
  assert.match(locked, /Set by head office\. Ask Test Owner to change it\./);
});

test('rendered: the till\'s waste modal and Back Office Wastage\'s draw main\'s HTML for the signed in venue', { skip: transformSync ? false : 'rolldown is not installed here' }, async () => {
  const rel = 'components/PosWasteModal.jsx';
  const mainUrl = new URL('components/__main_PosWasteModal.jsx', SRC_URL).href;
  MAIN_TEXT.set(mainUrl, mainTextOf(rel));
  const Main = (await import(mainUrl)).default;
  const Now = (await import(new URL(rel, SRC_URL).href)).default;
  for (const props of [
    { open: true, onClose: () => {}, locationId: HOME, showToast: () => {} },   // the till passes its own venue
    { open: true, onClose: () => {}, locationId: null, showToast: () => {} },
    { open: false, onClose: () => {}, locationId: HOME, showToast: () => {} },
  ]) {
    const today = renderToStaticMarkup(createElement(Main, props));
    assert.equal(renderToStaticMarkup(createElement(Now, props)), today, JSON.stringify({ open: props.open, locationId: props.locationId }));
  }
});

test('rendered: the shell pieces draw nothing new for a one site company', { skip: transformSync ? false : 'rolldown is not installed here' }, async () => {
  const { StockScopeProvider, StockSiteGate } = await import(new URL('backoffice/StockScope.jsx', SRC_URL).href);
  const { oneSiteScope } = await import(new URL('lib/stock/siteScope.js', SRC_URL).href);
  const Picker = (await import(new URL('backoffice/components/StockSitePicker.jsx', SRC_URL).href)).default;
  const Banner = (await import(new URL('backoffice/sections/stock/NewSiteBanner.jsx', SRC_URL).href)).default;
  const noop = () => {};
  const wrap = (scope, child) => renderToStaticMarkup(createElement(StockScopeProvider, { value: { scope, choice: null, setChoice: noop, access: { role: 'owner', sections: null }, userId: 'user-1', go: noop, reload: noop } }, child));
  const one = { ...oneSiteScope(HOME, { failed: false }), orgId: 'org-one', level: 'all', multiSince: null };
  for (const scope of [null, oneSiteScope(HOME), one]) {
    assert.equal(wrap(scope, createElement(Picker)), '', 'no picker');
    assert.equal(wrap(scope, createElement(Banner)), '', 'no banner');
  }
  assert.equal(renderToStaticMarkup(createElement(Picker)), '', 'no provider: no picker');
  // the gate: the screen itself for a one site company; the loading line while the scope loads
  const screen = (id) => createElement('main', { 'data-site': id }, 'today');
  assert.equal(wrap(one, createElement(StockSiteGate, { oneSiteId: HOME }, screen)), `<main data-site="${HOME}">today</main>`);
  assert.equal(wrap(oneSiteScope(HOME), createElement(StockSiteGate, { oneSiteId: HOME }, screen)), `<main data-site="${HOME}">today</main>`);
  assert.equal(wrap(null, createElement(StockSiteGate, { oneSiteId: HOME }, screen)), '<div style="padding:26px;color:var(--t3)">Loading…</div>');
  // a multi site company on All sites: PickASite, never the screen
  const multi = { ...one, multi: true, multiSince: '2026-10-01T00:00:00Z', sites: [{ id: 'a', name: 'Alpha' }, { id: 'b', name: 'Beta' }] };
  const all = wrap(multi, createElement(StockSiteGate, { oneSiteId: null }, screen));
  assert.match(all, /This screen works one site at a time\./);
  assert.match(all, />Alpha</); assert.match(all, />Beta</);
  assert.doesNotMatch(all, /data-site/);
  const picker = wrap(multi, createElement(Picker));
  assert.match(picker, /All sites \(2\)/);
  assert.match(picker, /<optgroup label="Sites">/);
});

// ── 4. the scope read and the site context, run (they import the browser client, so they load here) ──
test('fetchStockSiteScope: one call; a missing function, an error, junk or no answer in time is the one site scope', { skip: transformSync ? false : 'rolldown is not installed here' }, async () => {
  const { fetchStockSiteScope } = await import(new URL('lib/stock/siteScopeLoad.js', SRC_URL).href);
  const { oneSiteScope } = await import(new URL('lib/stock/siteScope.js', SRC_URL).href);
  const warn = console.warn; console.warn = () => {};
  try {
    const calls = [];
    const answer = (res) => ({ rpc: (fn, args) => { calls.push([fn, args]); return typeof res === 'function' ? res() : Promise.resolve(res); } });
    const good = { org_id: 'org-1', home_site: HOME, open_count: 2, multi_since: null, multi: true, level: 'sites_full', sections: ['inventory'],
      sites: [{ id: HOME, name: 'Test Site', status: 'active' }, { id: 'site-two', name: 'Second Site', status: 'active' }], closed_sites: [], groups: [], kitchens: [], editors: ['Test Owner'] };
    const s = await fetchStockSiteScope(HOME, { client: answer({ data: good, error: null }) });
    assert.deepEqual(calls, [['stock_site_scope', { p_location_id: HOME }]], 'one call, the signed in venue');
    assert.equal(s.multi, true); assert.equal(s.failed, false); assert.equal(s.level, 'sites_full'); assert.equal(s.orgId, 'org-1');
    assert.deepEqual(s.sites.map((x) => x.id), [HOME, 'site-two']);
    const today = oneSiteScope(HOME);
    for (const [what, client] of [
      ['missing function', answer({ data: null, error: { code: 'PGRST202', message: 'Could not find the function public.stock_site_scope' } })],
      ['refused', answer({ data: null, error: { code: '42501', message: 'Not allowed' } })],
      ['throws', answer(() => { throw new Error('offline'); })],
      ['rejects', answer(() => Promise.reject(new Error('offline')))],
      ['junk', answer({ data: 'nope', error: null })],
      ['no sites', answer({ data: { multi: true, sites: [] }, error: null })],
    ]) {
      const r = await fetchStockSiteScope(HOME, { client });
      assert.deepEqual(r, today, `${what}: the one site scope, today's screens`);
    }
    const late = await fetchStockSiteScope(HOME, { client: answer(() => new Promise(() => {})), timeoutMs: 20 });
    assert.deepEqual(late, today, 'no answer within the limit: today\'s screens');
    assert.deepEqual(await fetchStockSiteScope(null, { client: answer({ data: good }) }), oneSiteScope(null), 'no venue: nothing to read');
    assert.deepEqual(await fetchStockSiteScope(HOME, { client: {} }), today, 'no client');
  } finally { console.warn = warn; }
});

test('siteContext: only a site that is not the signed in venue is read; the signed in venue keeps the store', { skip: transformSync ? false : 'rolldown is not installed here' }, async () => {
  const { isForeignSite, fetchSiteStockContext } = await import(new URL('lib/stock/siteContext.js', SRC_URL).href);
  assert.equal(isForeignSite('site-two', HOME), true);
  assert.equal(isForeignSite(HOME, HOME), false);
  assert.equal(isForeignSite(null, HOME), false, 'no site named: the store');
  assert.equal(isForeignSite('site-two', null), false, 'no signed in venue known: the store, as today');
  const none = await fetchSiteStockContext(null);
  assert.deepEqual([none.menuItems, none.taxRates], [[], []]);
  assert.ok(none.error, 'no site: says so');
});

test('Order pad and Orders are proven in their own files (5.12.318: the company screens for every company, no proof against main any more)', () => {
  const draws = readAbs(path.join(HERE, 'oneSiteIdentityPurchasing.test.js'));
  assert.ok(draws.includes("test('OrderPad: one path for every company"), 'the Order pad has one path');
  assert.ok(draws.includes("test('the three routers: Loading, the company screen for every company"), 'Orders opens the company list');
  const kept = readAbs(path.join(HERE, 'oneSetOfScreens.purchasing.test.js'));
  assert.ok(kept.includes("'Orders: the order form: every item of the supplier"), 'nothing the older Orders did is lost');
  assert.deepEqual([...D3_ELSEWHERE].sort(), ['backoffice/sections/OrderPad.jsx', 'backoffice/sections/PurchaseOrders.jsx']);
});
