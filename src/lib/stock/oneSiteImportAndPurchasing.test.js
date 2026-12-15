// src/lib/stock/oneSiteImportAndPurchasing.test.js
//
// 14 Dec 2026 (owner's rule: no feature only for many sites). Two gaps closed for a ONE SITE company:
//   1. Stock items has Import (both choices, the check step, the running strip), for a login that may
//      change stock items. Same ImportModal and ImportRunningStrip as the many sites list. The file is
//      read for the one site: every row goes there whatever site name it carries, pars need no Site
//      column, each dish recipe is linked to its POS product (or held back in red), and the login
//      imports only the kinds its sections allow.
//   2. Purchasing > Due to order, Deliveries, Credits and Budgets open once the scope was read (they read
//      by company; a failed read keeps them closed, one site or many). Deliveries asks where the delivery
//      lands, as Orders > Accept delivery does. The Order pad shows the one site's budget.
// The pure rules are run; the screens are pinned by their source text (the repo's way for JSX).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { canOpenRoute, stockAccessOf, filterNav, NAV_IA } from '../boSections.js';
import { oneSiteScope, scopeAnswer, canEditCompany } from './siteScope.js';
import { parseCsv, detectSource, mapFile, stageFile } from './importMappers.js';
import { importKindsFor, leftOutWords, linkDishes, blockerWords, replaceWords, otherSitesWords, IMPORT_KIND_SECTION } from './importOneSite.js';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const owner = { role: 'owner', sections: null };
// a one site scope as stock_site_scope answers it (the company is named); a failed read names none
const ONE = stockAccessOf({ ...oneSiteScope('a', { failed: false }), orgId: 'org-1', level: 'all' });
const FAILED = stockAccessOf(oneSiteScope('a'));
const MULTI = stockAccessOf({ orgId: 'org-1', multi: true, level: 'all', sites: [{ id: 'a' }, { id: 'b' }], kitchens: [], sections: null });

// The one site, and ImportModal's own steps for a file (parseCsv, detectSource, mapFile, stageFile).
const SITE = { id: '11111111-1111-4111-8111-111111111111', name: 'Joes Pizza' };
const stage = (csv, { source = null, oneSite = SITE } = {}) => {
  const table = parseCsv(csv);
  const src = source || detectSource(table[0]);
  const mapped = mapFile(table, { source: src, oneSite: !!oneSite });
  return { mapped, ...stageFile(mapped, { siteIdByName: [SITE], oneSite }) };
};

// ── Gap 1: Import on the one site Stock items screen ──────────────────────────────────────────────

test('Import: the router hands a one site company OneSiteStockItems; a many sites company is untouched', () => {
  const src = read('backoffice/sections/StockItems.jsx');
  assert.match(src, /if \(!sc\.multi\) return <OneSiteStockItems orgCtx=\{orgCtx\} siteId=\{siteId\} \/>;/);
  assert.match(src, /return <CompanyItemList orgCtx=\{orgCtx\} onOpen=/);
});

test('Import: one site screen offers both choices and reuses ImportModal and ImportRunningStrip (no copy)', () => {
  const src = read('backoffice/sections/stock/items/OneSiteStockItems.jsx');
  assert.match(src, /import ImportModal from '\.\/ImportModal';/);
  assert.match(src, /import ImportRunningStrip from '\.\/ImportRunningStrip';/);
  assert.match(src, /label: 'Import CSV'/);
  assert.match(src, /label: 'Import from Nory or MarketMan'/);
  assert.match(src, /open\('csv'\)/);
  assert.match(src, /open\('nory_marketman'\)/);
  assert.doesNotMatch(src, /stockApi\.import/, 'the import calls stay in ImportModal');
  assert.doesNotMatch(src, /till/i);
  assert.doesNotMatch(src, /[–—]/);
});

test('Import: only a login that may change stock items, and only once the company is known', () => {
  const src = read('backoffice/sections/stock/items/OneSiteStockItems.jsx');
  assert.match(src, /sc\.canEditCompany\?\.\('inventory'\)/);
  assert.match(src, /const canImport = editor && !!orgId && sites\.length > 0;/);
  assert.match(src, /if \(!canImport\) return <StockItemsSplit orgCtx=\{orgCtx\} siteId=\{siteId\} \/>;/, 'no right, no company: today\'s screen alone');
  // the rule it asks, run: a one site company follows the Back Office section rule
  const one = oneSiteScope('a', { failed: false });
  assert.equal(canEditCompany(one, 'inventory', { role: 'manager', sections: ['inventory'] }), true);
  assert.equal(canEditCompany(one, 'inventory', { role: 'manager', sections: ['reports'] }), false);
  assert.equal(canEditCompany(one, 'inventory', { role: 'owner', sections: null }), true);
  const ans = scopeAnswer({ scope: { ...one, orgId: 'org-1' }, homeId: 'a', access: { role: 'manager', sections: ['purchasing'] } });
  assert.equal(ans.canEditCompany('inventory'), false);
  assert.equal(ans.orgId, 'org-1');
});

test('Import: the Sites choice is hidden for one site, shown as before everywhere else', () => {
  const modal = read('backoffice/sections/stock/items/ImportModal.jsx');
  assert.match(modal, /supplier = null, hideSites = false, allowKinds = null, onClose/);
  assert.match(modal, /const oneSite = hideSites && \(sites \|\| \[\]\)\.length === 1 \? sites\[0\] : null;/, 'the one site: hideSites with exactly one site');
  assert.match(modal, /\{step === 'check' && !oneSite && \(\n\s+<Field label="Sites"/);
  assert.match(read('backoffice/sections/stock/items/OneSiteStockItems.jsx'), /<ImportModal orgId=\{orgId\} sites=\{sites\} source=\{source\} hideSites allowKinds=\{allowKinds\} /);
  const many = read('backoffice/sections/stock/items/CompanyItemList.jsx');
  assert.doesNotMatch(many, /hideSites/, 'many sites list: the Sites choice stays');
  assert.match(read('backoffice/sections/stock/suppliers/SupplierItemsTab.jsx'), /ImportModal/);
});

test('Import: the list reads again when an import finishes or the pop up closes; the open draft is not replaced', () => {
  const one = read('backoffice/sections/stock/items/OneSiteStockItems.jsx');
  assert.match(one, /onFinished=\{\(job\) => \{ setTick\(\(t\) => t \+ 1\);/);
  assert.match(one, /refreshTick=\{tick\}/);
  assert.match(one, /onClose=\{\(\) => \{ setSource\(null\); setTick\(\(t\) => t \+ 1\); \}\}/);
  const split = read('backoffice/sections/stock/items/StockItemsSplit.jsx');
  assert.match(split, /export default function StockItemsSplit\(\{ orgCtx = null, siteId = null, refreshTick = 0 \}\)/);
  assert.match(split, /if \(!\(refreshTick > 0\)\) return undefined; const h = setTimeout\(\(\) => reload\(\), 0\);/, 'reload() with no id: the open draft stays');
});

test('Import: toasts go through the store\'s showToast', () => {
  const src = read('backoffice/sections/stock/items/OneSiteStockItems.jsx');
  assert.match(src, /useStore\(\(s\) => s\.showToast\)/);
  assert.match(src, /Import finished\. The list is up to date\./);
});

test('Import: the database lets a one site company import (stock_co__guard holds a login back only in a multi site company)', () => {
  const sql = fs.readFileSync(new URL('../../../supabase/migrations/20261024a_OPS_stock_native_1.sql', import.meta.url), 'utf8');
  const guard = sql.slice(sql.indexOf('create or replace function public.stock_co__guard('));
  assert.match(guard.slice(0, 5000), /if v_multi and p_need = 'company' and v_level is distinct from 'all' then/);
});

// ── Gap 1, the file: every row at the one site, whatever the file calls it ─────────────────────────

test('Import file: a Nory Location that is not the venue\'s ServOS name still puts every item and supplier at the one site', () => {
  const r = stage('Name,Category,Unit,Supplier,Price,Pack size,Location\nMozzarella,Dairy,kg,Brakes,12,1 x 2kg,Joes Pizza Leeds\nFlour,Dry,kg,Brakes,9,1 x 16kg,Joes Pizza Leeds\n', { source: 'nory' });
  assert.deepEqual(r.rows.map((x) => x.kind), ['item', 'item', 'supplier', 'supplier_item', 'supplier_item']);
  for (const x of r.rows) assert.equal(x.sites, null, `${x.kind} ${x.data.name || x.data.item}: sites null, so the job's one site applies (an empty list put it nowhere)`);
  assert.deepEqual(r.problems.filter((p) => /no site called/.test(p.words)), [], 'no "no site called" line: the name means this site');
  assert.deepEqual(r.otherSites, ['Joes Pizza Leeds']);
  assert.equal(otherSitesWords(r.otherSites, SITE.name), 'The file names a site called "Joes Pizza Leeds". This company has one site, so every row is for Joes Pizza.');
});

test('Import file: a MarketMan Buyer name, a plain CSV Site and a Sites cell all mean the one site', () => {
  const mm = stage('Item Name,UOM,Vendor Name,Price,Buyer Name\nFlour,kg,Sysco,9,Joes Pizza - Main St\n', { source: 'marketman' });
  assert.equal(mm.mapped.source, 'marketman');
  assert.ok(mm.rows.length >= 2);
  for (const x of mm.rows) assert.equal(x.sites, null, `${x.kind}: the one site`);
  assert.deepEqual(mm.otherSites, ['Joes Pizza - Main St']);
  const csv = stage('Name,Unit,Site,Sites\nFlour,kg,Kitchen,North; South\nSalt,kg,joes pizza,All\n');
  for (const x of csv.rows) assert.equal(x.sites, null);
  assert.deepEqual(csv.otherSites.sort(), ['Kitchen', 'North', 'South'], 'the venue\'s own name (any case) and All are not another site');
  assert.match(otherSitesWords(csv.otherSites, SITE.name), /^The file names 3 sites: "Kitchen", "North" and "South"\. This company has one site, so every row is for Joes Pizza\.$/);
  // a price row that names a site is the price at the one site; a price row with none stays the company price
  const prices = stage('Supplier,Item,Pack size,Price,Site\nBrakes,Flour,1 x 16kg,9,Leeds\nBrakes,Salt,1 x 1kg,2,\n');
  const si = prices.rows.filter((x) => x.kind === 'supplier_item');
  assert.deepEqual(si.map((x) => [x.data.item, x.data.site, x.sites]), [['Flour', 'Joes Pizza', null], ['Salt', null, null]]);
});

test('Import file: pars need only Item and Par level at one site, and always name the site as ServOS has it', () => {
  for (const csv of ['Item,Par level\nFlour,10\n', 'Item,Site,Par level\nFlour,,10\n', 'Item,Site,Par level\nFlour,High Street,10\n']) {
    const r = stage(csv);
    assert.deepEqual(r.mapped.order, ['pars'], `${csv.split('\n')[0]}: read as pars`);
    assert.deepEqual(r.rows.map((x) => [x.kind, x.data.item, x.data.site, x.data.par_level, x.sites]), [['par', 'Flour', 'Joes Pizza', 10, null]], csv);
    assert.deepEqual(r.problems, []);
  }
  // two sites in the file for one item: one par (the first), and both names said once
  const two = stage('Item,Site,Par level\nFlour,Leeds,10\nFlour,York,12\n');
  assert.deepEqual(two.rows.map((x) => [x.data.item, x.data.site, x.data.par_level]), [['Flour', 'Joes Pizza', 10]]);
  assert.deepEqual(two.otherSites, ['Leeds', 'York']);
  // items with a par column: the items and their pars, in that order (items stage first)
  const both = stage('Name,Unit,Par\nFlour,kg,10\n');
  assert.deepEqual(both.rows.map((x) => [x.kind, x.data.name || x.data.item, x.data.site ?? null]), [['item', 'Flour', null], ['par', 'Flour', 'Joes Pizza']]);
});

test('Import file: a many sites company reads exactly as before (sites by name, pars need a Site, a wrong name is said)', () => {
  const sites = [SITE, { id: '22222222-2222-4222-8222-222222222222', name: 'York' }];
  const run = (csv, source = null) => { const t = parseCsv(csv); const m = mapFile(t, { source: source || detectSource(t[0]) }); return { m, ...stageFile(m, { siteIdByName: sites }) }; };
  const nory = run('Name,Category,Unit,Location\nMozzarella,Dairy,kg,Joes Pizza Leeds\n', 'nory');
  assert.deepEqual(nory.rows[0].sites, [], 'many sites: an unknown name is still no site (the Sites hint and checklist are there)');
  assert.deepEqual(nory.problems.map((p) => p.words), ['Row 2: no site called "Joes Pizza Leeds".']);
  assert.deepEqual(nory.otherSites, []);
  assert.deepEqual(run('Item,Par level\nFlour,10\n').m.order, ['items'], 'many sites: a par needs a Site');
  const named = run('Name,Unit,Sites\nFlour,kg,York\n');
  assert.deepEqual(named.rows[0].sites, ['22222222-2222-4222-8222-222222222222']);
  const par = run('Item,Site,Par level\nFlour,York,10\n');
  assert.equal(par.rows[0].data.site, 'York');
});

test('Import modal: a one site file is read for its site and every row goes up for it', () => {
  const modal = read('backoffice/sections/stock/items/ImportModal.jsx');
  assert.match(modal, /const mapped = mapFile\(table, \{ source: src, kinds: wanted, oneSite: !!oneSite \}\);/);
  assert.match(modal, /stageFile\(kept, \{ siteIdByName: sc\.sites, currency: unitPicks\.code, oneSite \}\)/);
  assert.match(modal, /setOtherSites\(otherSitesWords\(read\.otherSites, oneSite\.name\)\);/);
  assert.match(modal, /Pars need only Item and Par level\./);
  assert.doesNotMatch(modal.slice(modal.indexOf('export default')), /[\u2013\u2014]|\btill\b/i);
});

// ── Gap 1, dish recipes: linked to a POS product, or held back ──────────────────────────────────────

const PRODUCTS = [
  { id: 'm1', name: 'Margherita' }, { id: 'm2', name: 'Coke' }, { id: 'm3', name: 'coke ' },
  { id: 'p', name: 'Pizza' }, { id: 'p1', name: 'Pizza Small', parentId: 'p' }, { id: 'old', name: 'Garlic bread', archived: true },
  { id: 'm9', name: 'Pepperoni' },
];

test('Import dishes: each dish links to one POS product (its POS item, else its own name); no single match holds the import', () => {
  const r = stage('Recipe,Ingredient,Qty,Unit,Kind,POS item\nMargherita,Flour,0.2,kg,,\nCoke,Flour,1,each,,\nPizza,Flour,1,kg,,\nDough,Flour,1,kg,Prep,\nGarlic bread,Flour,1,kg,,\nPepp,Flour,1,kg,,Pepperoni\nHawaiian,Flour,1,kg,,Hawaii\nTwo,Flour,1,kg,,m9\n');
  const d = linkDishes(r.rows, PRODUCTS);
  const by = Object.fromEntries(d.rows.map((x) => [x.data.name, x.data.till_product]));
  assert.equal(by.Margherita, 'm1', 'no POS item: the product with the same name, by its id');
  assert.equal(by.Pepp, 'm9', 'a POS item by name: that product, by its id');
  assert.equal(by.Two, 'm9', 'a POS item by id: that product');
  assert.equal(by.Dough, null, 'a Prep recipe is not linked (it shows under Prep)');
  assert.equal(d.linked, 1, 'one dish linked by its own name');
  assert.deepEqual(d.blockers.map((b) => [b.row, b.name]), [[3, 'Coke'], [4, 'Pizza'], [6, 'Garlic bread'], [8, 'Hawaiian']], 'file rows, in order');
  const words = Object.fromEntries(d.blockers.map((b) => [b.name, blockerWords(b)]));
  assert.equal(words.Coke, 'Row 3: Coke: 2 POS products are called Coke. Rename one of them on the POS, or put the product\'s id in the POS item column.');
  assert.equal(words.Pizza, 'Row 4: Pizza: Pizza is sold in sizes on the POS. Make a recipe for each size and put the size\'s name in the POS item column.');
  assert.match(words['Garlic bread'], /^Row 6: Garlic bread: no POS product has this name\. Add a POS item column/, 'an archived product is not a match');
  assert.match(words.Hawaiian, /^Row 8: Hawaiian: no POS product is called Hawaii\. Correct the POS item, or leave it empty/);
  for (const w of Object.values(words)) assert.doesNotMatch(w, /[\u2013\u2014]|\btill\b/i);
  // other rows pass untouched
  const items = stage('Name,Unit\nFlour,kg\n').rows;
  assert.deepEqual(linkDishes(items, PRODUCTS), { rows: items, blockers: [], linked: 0, replaces: [] });
});

test('Import dishes: a dish that takes a POS product from a recipe of another name is said, never silent', () => {
  const r = stage('Recipe,Ingredient,Qty,Unit\nMargherita,Flour,0.2,kg\nPepperoni,Flour,0.2,kg\n');
  // Margherita on the POS has the recipe "Margherita pizza" now; Pepperoni has its own recipe of the same name
  const d = linkDishes(r.rows, PRODUCTS, { current: new Map([['m1', 'Margherita pizza'], ['m9', 'pepperoni']]) });
  assert.deepEqual(d.replaces, [{ row: 2, name: 'Margherita', product: 'Margherita', was: 'Margherita pizza' }]);
  assert.equal(replaceWords(d.replaces[0]), 'Row 2: Margherita replaces Margherita pizza as the recipe of the POS product Margherita.');
  assert.deepEqual(linkDishes(r.rows, PRODUCTS, { current: { m1: 'Margherita' } }).replaces, [], 'the same recipe: nothing to say');
  const modal = read('backoffice/sections/stock/items/ImportModal.jsx');
  assert.match(modal, /const rr = await fetchRecipes\(oneSite\.id\);/, 'the recipe each product has now');
  assert.match(modal, /if \(rr\.error\) \{ fail\('The recipes of this site could not be read, so the dishes in the file cannot be checked\. Try again\.'\); return; \}/, 'a failed read stops: never a silent replace');
  assert.match(modal, /const dishes = linkDishes\(fileRows, posProducts, \{ current \}\);/);
  assert.match(modal, /<Notice tone="warn">/);
});

test('Import modal: a dish with no POS product holds Import back, in red; one site words, no Recipe missing', () => {
  const modal = read('backoffice/sections/stock/items/ImportModal.jsx');
  assert.match(modal, /const \{ menuItems: posProducts \} = useSiteStockContext\(oneSite\?\.id \|\| null\);/, 'the one site\'s POS products (the store menu, no read)');
  assert.match(modal, /disabled=\{busy \|\| problems > 0 \|\| blockers\.length > 0 \|\| !chosen\.length\}/, 'Import waits while a dish cannot be linked');
  assert.match(modal, /\{blockers\.slice\(0, 5\)\.map\(\(b, i\) => <div key=\{i\}>\{blockerWords\(b\)\}<\/div>\)\}/);
  // the pick step: one site hears its own words, never Recipe missing (a many sites screen)
  const pick = modal.slice(modal.indexOf('{oneSite\n'), modal.indexOf("{step === 'staging'"));
  const oneWords = pick.slice(0, pick.indexOf(': <div style={ui.sub}>Nothing changes'));
  assert.match(oneWords, /Each dish recipe is linked to its POS product/);
  assert.doesNotMatch(oneWords, /Recipe missing|Sites tab/);
  assert.match(modal, /The others are not linked: Recipe missing offers that\./, 'many sites words unchanged');
});

// ── Gap 1, rights: a login imports only what its sections let it change ────────────────────────────

test('Import rights: each kind needs the section of the screen that changes it; the rest is left out, in words', () => {
  assert.deepEqual({ ...IMPORT_KIND_SECTION }, { items: 'inventory', pars: 'inventory', bridges: 'inventory', suppliers: 'purchasing', supplier_items: 'purchasing', recipes: 'produce' });
  const one = oneSiteScope('a', { failed: false });
  const kindsOf = (sections) => importKindsFor((s) => canEditCompany(one, s, { role: 'manager', sections }));
  assert.deepEqual(kindsOf(['inventory']), ['items', 'pars', 'bridges'], 'Inventory only: no suppliers, prices or recipes');
  assert.deepEqual(kindsOf(['inventory', 'purchasing']), ['items', 'pars', 'bridges', 'suppliers', 'supplier_items']);
  assert.deepEqual(kindsOf(['inventory', 'produce']), ['items', 'pars', 'bridges', 'recipes']);
  assert.deepEqual(importKindsFor((s) => canEditCompany(one, s, { role: 'owner', sections: null })), Object.keys(IMPORT_KIND_SECTION), 'an owner: everything');
  assert.deepEqual(importKindsFor(() => { throw new Error('no'); }), [], 'a rule that fails allows nothing');
  assert.equal(leftOutWords(['recipes']), 'Left out: the recipes in this file. Changing them needs the Produce section.');
  assert.equal(leftOutWords(['suppliers', 'supplier_items', 'recipes']), 'Left out: the suppliers, prices and recipes in this file. Changing them needs the Purchasing and Produce sections.');
  assert.equal(leftOutWords([]), '');
  const modal = read('backoffice/sections/stock/items/ImportModal.jsx');
  assert.match(modal, /const dropped = allowKinds \? order\.filter\(\(k\) => !allowKinds\.includes\(k\)\) : \[\];/);
  assert.match(modal, /Nothing else in this file can be imported\./);
  const page = read('backoffice/sections/stock/items/OneSiteStockItems.jsx');
  assert.match(page, /importKindsFor\(\(section\) => !!sc\.canEditCompany\?\.\(section\)\)/);
  assert.doesNotMatch(read('backoffice/sections/stock/items/CompanyItemList.jsx'), /allowKinds/, 'many sites list unchanged');
});

// ── Gap 2: the Purchasing screens ─────────────────────────────────────────────────────────────────

test('Gates: Due to order, Deliveries, Credits and Budgets open for one site once the scope was read; a failed read keeps them closed', () => {
  for (const id of ['due-to-order', 'stock-deliveries', 'credits', 'budgets']) {
    assert.equal(canOpenRoute(id, { ...owner, stock: ONE }), true, `${id}: one site`);
    assert.equal(canOpenRoute(id, { ...owner, stock: MULTI }), true, `${id}: many sites unchanged`);
    assert.equal(canOpenRoute(id, { ...owner, stock: stockAccessOf(null) }), false, `${id}: while loading`);
    assert.equal(canOpenRoute(id, { ...owner, stock: FAILED }), false, `${id}: a failed read (timeout, error) names no company, so it stays closed`);
    assert.equal(canOpenRoute(id, { role: 'manager', sections: ['purchasing'], stock: ONE }), true, `${id}: a buyer`);
    assert.equal(canOpenRoute(id, { role: 'manager', sections: ['reports'], stock: ONE }), false, `${id}: no Purchasing section`);
  }
  // the failed read is what siteScopeLoad.js answers on a timeout or an error: ready, no company
  assert.deepEqual([FAILED.ready, FAILED.companyKnown, FAILED.multi], [true, false, false]);
  assert.equal(canOpenRoute('forecast', { ...owner, stock: FAILED }), true, 'Forecast reads by site, so it still opens');
  const kids = filterNav(NAV_IA, { ...owner, stock: ONE }).find((r) => r.label === 'Purchasing').children.map((c) => c[0]);
  assert.deepEqual(kids, ['order-pad', 'due-to-order', 'forecast', 'suppliers', 'purchase-orders', 'stock-deliveries', 'invoices', 'credits', 'price-changes', 'budgets']);
  assert.match(read('lib/boSections.js'), /companyKnown: !!scope && !scope\.failed && !!scope\.orgId,/);
});

test('Deliveries: one site gets the board with no Site column and no kitchen group, and Receive lands where Orders does', () => {
  const board = read('backoffice/sections/purchasing/StockDeliveries.jsx');
  assert.match(board, /const one = !sc\.multi;/);
  assert.match(board, /\{!one && <Td strong>\{r\.site_name \|\| sc\.siteName\(r\.location_id\)\}<\/Td>\}/);
  assert.match(board, /<thead><tr>\{!one && <Th>Site<\/Th>\}/);
  assert.match(board, /\{!one && !loading && board\.rows\.kitchen\.length > 0 && \(/, 'one site has no central kitchen group');
  assert.match(board, /one \? 'What is due today, what is coming and what is late\.' : 'What is due at every site today, what is coming and what is late\.'/);
  assert.match(board, /<ReceivePanel po=\{receiving\} pickArea=\{one\} /);
  const panel = read('backoffice/sections/purchasing/ReceivePanel.jsx');
  assert.match(panel, /export default function ReceivePanel\(\{ po, pickArea = false, onDone, onClose \}\)/);
  assert.match(panel, /receivePurchaseOrder\(po\.po_id, loc, receipts, \{ areaId: pickArea \? \(landArea \|\| null\) : null \}\)/, 'many sites: no area, as before');
  assert.match(panel, /setLandArea\(list\.find\(\(a\) => a\.isReceiving\)\?\.id \|\| ''\);/, 'the receiving area first, as Orders does');
  assert.match(panel, /\{pickArea && areas\.length > 0 && \(\n\s+<Field label="Lands in"/);
  assert.match(panel, /stockApi\.saveCreditRequest\(/, 'Not coming on a short line raises a credit request');
  const orders = read('backoffice/sections/purchasing/PurchaseOrdersSite.jsx');
  assert.match(orders, /setLandArea\(areas\.find\(a => a\.isReceiving\)\?\.id \|\| ''\);/, 'Orders > Accept delivery starts on the receiving area too');
  for (const src of [board, panel]) assert.doesNotMatch(src.slice(src.indexOf('export default')), /[\u2013\u2014]/);
});

test('Order pad: a one site company sees the budget it set on Budgets, from the read it already makes', () => {
  const pad = read('backoffice/sections/OrderPad.jsx');
  assert.match(pad, /setOneBudget\(cx\.error \? null : \(cx\.data\?\.budget \|\| null\)\);/);
  assert.match(pad, /<BudgetBar budget=\{multi \? ctx\?\.budget : oneBudget\} basketTotal=\{basketTotal\} symbol=\{symbol\} \/>/);
  assert.doesNotMatch(pad, /\{multi && <BudgetBar/, 'not many sites only any more');
  const sql = fs.readFileSync(new URL('../../../supabase/migrations/20261027a_OPS_stock_native_3.sql', import.meta.url), 'utf8');
  const ctx = sql.slice(sql.indexOf('create or replace function public.stock_order_pad_context('));
  assert.match(ctx.slice(0, ctx.indexOf('$fn$;', ctx.indexOf('as $fn$'))), /'budget', v_budget/, 'the read answers the budget for any site');
});

test('Due to order: one site has no Site column and says it in words for one site', () => {
  const src = read('backoffice/sections/purchasing/DueToOrder.jsx');
  assert.match(src, /const one = !sc\.multi;/);
  assert.match(src, /\{!one && <Th>Site<\/Th>\}/);
  assert.match(src, /\{!one && <Td strong>\{r\.site_name \|\| sc\.siteName\(r\.location_id\)\}<\/Td>\}/);
  assert.match(src, /One board for head office: every site and supplier/, 'many sites words unchanged');
  assert.doesNotMatch(src.slice(src.indexOf('export default')), /[–—]/);
});

test('Credits: one site has no Site column and no Site choice in a new request; many sites keep both', () => {
  const src = read('backoffice/sections/purchasing/Credits.jsx');
  assert.match(src, /const one = !sc\.multi;/);
  assert.match(src, /\{!one && <Th>Site<\/Th>\}/);
  const modal = read('backoffice/sections/purchasing/CreditRequestModal.jsx');
  assert.match(modal, /\{sc\.multi && <Field label="Site">/);
  assert.match(modal, /useState\(request\?\.location_id \|\| sc\.oneSite\?\.id \|\| ''\)/, 'the one site is chosen already');
  assert.match(modal, /sc\.multi \? 'Pick the site and the supplier\.' : 'Pick the supplier\.'/);
});

test('Budgets: one site has its one row and no Company default row; many sites keep both', () => {
  const src = read('backoffice/sections/purchasing/Budgets.jsx');
  assert.match(src, /const one = !sc\.multi;/);
  assert.match(src, /\{!one && <tr>\n\s+<Td strong>Company default<\/Td>/);
  assert.match(src, /A weekly purchase budget per site\./, 'many sites words unchanged');
});

test('the database behind the opened screens has no multi site check (read scope and guard only)', () => {
  const sql = fs.readFileSync(new URL('../../../supabase/migrations/20261027a_OPS_stock_native_3.sql', import.meta.url), 'utf8');
  for (const fn of ['stock_due_to_order', 'stock_deliveries_board', 'stock_credits_page', 'stock_budget_board', 'stock_save_budget', 'stock_save_credit_request', 'stock_save_credit_note', 'stock_credit_set_status', 'stock_co__budget_of']) {
    const at = sql.indexOf(`create or replace function public.${fn}(`);
    assert.ok(at > 0, fn);
    const body = sql.slice(at, sql.indexOf('$fn$;', sql.indexOf('as $fn$', at)));
    assert.doesNotMatch(body, /stock_co__multi|A one site company/, `${fn} does not refuse a one site company`);
  }
});
