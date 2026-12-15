// src/lib/stock/oneSiteImportAndPurchasing.test.js
//
// 14 Dec 2026 (owner's rule: no feature only for many sites). Two gaps closed for a ONE SITE company:
//   1. Stock items has Import (both choices, the check step, the running strip), for a login that may
//      change stock items. Same ImportModal and ImportRunningStrip as the many sites list. The file is
//      read for the one site: every row goes there whatever site name it carries, pars need no Site
//      column, each dish recipe is linked to its POS product (or held back in red), and the login
//      imports only the kinds its sections allow.
//   2. Purchasing > Due to order, Deliveries, Credits and Budgets open once the scope was read (they read
//      by company; a failed read keeps them closed, one site or many). Deliveries and Orders receive
//      through the one receive panel (oneWayToReceive.test.js). The Order pad shows the one site's budget.
// The pure rules are run; the screens are pinned by their source text (the repo's way for JSX).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { canOpenRoute, stockAccessOf, filterNav, NAV_IA } from '../boSections.js';
import { oneSiteScope, scopeAnswer, canEditCompany } from './siteScope.js';
import { parseCsv, detectSource, mapFile, stageFile, agreedRowCount } from './importMappers.js';
import { importKindsFor, leftOutWords, linkDishes, blockerWords, replaceWords, otherSitesWords, siteRowsWords, recipesName, IMPORT_KIND_SECTION } from './importOneSite.js';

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
  const mapped = mapFile(table, { source: src, oneSite: oneSite || false });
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
  assert.match(one, /onFinished=\{\(job\) => \{ if \(!firstFinish\(bgImport\.queueId\)\) return; setTick\(\(t\) => t \+ 1\);/);
  assert.match(one, /refreshTick=\{tick\}/);
  assert.match(one, /onClose=\{\(\) => \{ setSource\(null\); setTick\(\(t\) => t \+ 1\); \}\}/);
  const split = read('backoffice/sections/stock/items/StockItemsSplit.jsx');
  assert.match(split, /export default function StockItemsSplit\(\{ orgCtx = null, siteId = null, refreshTick = 0 \}\)/);
  assert.match(split, /if \(!\(refreshTick > 0\)\) return undefined; const h = setTimeout\(\(\) => reload\(\), 0\);/, 'reload() with no id: the open draft stays');
});

test('Import: toasts go through the store\'s showToast, and say "with notes" when rows were refused', () => {
  const src = read('backoffice/sections/stock/items/OneSiteStockItems.jsx');
  assert.match(src, /useStore\(\(s\) => s\.showToast\)/);
  assert.match(src, /if \(job\?\.status === 'done'\) \{ const t = importFinishedToast\(job\); toast\(t\.words, t\.tone\); \}/, 'the same finished toast as the many sites list');
  assert.doesNotMatch(src, /toast\('Import finished\. The list is up to date\.'\)/, 'never "up to date" in green when rows were refused');
});

test('Import: the one site strip is kept while Back Office is open and carries the job id and the agreed rows', () => {
  const src = read('backoffice/sections/stock/items/OneSiteStockItems.jsx');
  assert.match(src, /const \{ bgImport, startBgImport, endBgImport, firstFinish \} = useKeptImport\('items'\);/);
  assert.doesNotMatch(src, /const \[bgImport, setBgImport\] = useState/, 'never held only by the page: leaving the section loses the notes');
  assert.match(src, /<ImportRunningStrip key=\{bgImport\.queueId\} queueId=\{bgImport\.queueId\} jobId=\{bgImport\.jobId\} fileName=\{bgImport\.fileName\} agreedRows=\{bgImport\.agreedRows\}/,
    'the job id reads every refused row past 50; the agreed rows say whether the terms were saved');
  assert.match(src, /onStarted=\{startBgImport\}/);
  assert.match(src, /onDismiss=\{endBgImport\}/);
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
  assert.equal(otherSitesWords(r.otherSites, SITE.name), 'The file names a site called "Joes Pizza Leeds". This company has one site, so everything imported goes to Joes Pizza.');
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
  assert.match(otherSitesWords(csv.otherSites, SITE.name), /^The file names 3 sites: "Kitchen", "North" and "South"\. This company has one site, so everything imported goes to Joes Pizza\.$/);
  // review fix: EVERY price row is the price at the one site, whether the file names a site or not, so a
  // file with a Site column and a later file without one land the same way (before, the first locked the
  // site's own price and the second only changed the company price, which the site no longer followed)
  const prices = stage('Supplier,Item,Pack size,Price,Site\nBrakes,Flour,1 x 16kg,9,Leeds\nBrakes,Salt,1 x 1kg,2,\n');
  const si = prices.rows.filter((x) => x.kind === 'supplier_item');
  assert.deepEqual(si.map((x) => [x.data.item, x.data.site, x.sites]), [['Flour', 'Joes Pizza', null], ['Salt', 'Joes Pizza', null]]);
});

test('Import file: one site prices always land at the site, so a second price list with no Site column still changes what the venue pays', () => {
  const siteOf = (csv, source = null) => stage(csv, { source }).rows.filter((x) => x.kind === 'supplier_item').map((x) => [x.data.item, x.data.pack_price, x.data.site]);
  // the first file names a site (a Location column), the second is a plain price list: the same site both times
  assert.deepEqual(siteOf('Supplier,Item,Pack size,Price,Location\nBrakes,Flour,1 x 16kg,8,Main St\n'), [['Flour', 8, 'Joes Pizza']]);
  assert.deepEqual(siteOf('Supplier,Item,Pack size,Price\nBrakes,Flour,1 x 16kg,10\n'), [['Flour', 10, 'Joes Pizza']]);
  // Nory and MarketMan price lists too (their first row was the company price before)
  assert.deepEqual(siteOf('Name,Unit,Supplier,Price,Pack size,Location\nFlour,kg,Brakes,10,1 x 16kg,Joes Pizza Leeds\n', 'nory'), [['Flour', 10, 'Joes Pizza']]);
  assert.deepEqual(siteOf('Item Name,UOM,Vendor Name,Price,Buyer Name\nFlour,kg,Sysco,9,Main St\n', 'marketman'), [['Flour', 9, 'Joes Pizza']]);
  // why it matters: the database writes a price that names a site as that site's own price (as an invoice
  // price at a one site company does), and a price that names none only as the company price, which a site
  // with its own price no longer follows (20261208a stock_co__import_apply, 20261024a stock_co__following)
  const sql = fs.readFileSync(new URL('../../../supabase/migrations/20261208a_OPS_stock_import_unit_bridges.sql', import.meta.url), 'utf8');
  const apply = sql.slice(sql.indexOf("elsif r.kind = 'supplier_item' then"));
  assert.match(apply.slice(0, 6000), /elsif v_loc is not null then\n\s+perform public\.stock_co__price_apply\(v_j\.org_id, jsonb_build_array\(jsonb_build_object\('supplier_item_id', v_id, 'item_id', v_item,\n\s+'location_id', v_loc,/);
  assert.match(apply.slice(0, 6000), /elsif r\.action = 'change' then\n\s+perform public\.stock_co__price_apply\(v_j\.org_id, jsonb_build_array\(jsonb_build_object\('supplier_item_id', v_id, 'item_id', v_item,\n\s+'location_id', null,/);
  // a many sites company is untouched: a price with no site stays the company price
  const t = parseCsv('Supplier,Item,Pack size,Price\nBrakes,Flour,1 x 16kg,10\n');
  const many = stageFile(mapFile(t, { source: 'csv' }), { siteIdByName: [SITE] }).rows.filter((x) => x.kind === 'supplier_item');
  assert.equal(many[0].data.site, null);
});

test('Import file: pars need only Item and Par level at one site, and always name the site as ServOS has it', () => {
  for (const csv of ['Item,Par level\nFlour,10\n', 'Item,Site,Par level\nFlour,,10\n', 'Item,Site,Par level\nFlour,High Street,10\n']) {
    const r = stage(csv);
    assert.deepEqual(r.mapped.order, ['pars'], `${csv.split('\n')[0]}: read as pars`);
    assert.deepEqual(r.rows.map((x) => [x.kind, x.data.item, x.data.site, x.data.par_level, x.sites]), [['par', 'Flour', 'Joes Pizza', 10, null]], csv);
    assert.deepEqual(r.problems, []);
  }
  // two sites in the file for one item, neither the venue: the first site's par, both names said once,
  // and a line says whose par it is
  const two = stage('Item,Site,Par level\nFlour,Leeds,10\nFlour,York,12\n');
  assert.deepEqual(two.rows.map((x) => [x.data.item, x.data.site, x.data.par_level]), [['Flour', 'Joes Pizza', 10]]);
  assert.deepEqual(two.otherSites, ['Leeds', 'York']);
  assert.deepEqual(siteRowsWords(two.siteRows, SITE.name), ['1 par has no row for Joes Pizza, so the row of the first site the file names is used: "Leeds". 1 row for another site is left out. Check it after the import.']);
  // items with a par column: the items and their pars, in that order (items stage first)
  const both = stage('Name,Unit,Par\nFlour,kg,10\n');
  assert.deepEqual(both.rows.map((x) => [x.kind, x.data.name || x.data.item, x.data.site ?? null]), [['item', 'Flour', null], ['par', 'Flour', 'Joes Pizza']]);
});

test('Import file: a file with many locations gives the venue its OWN pars and prices, wherever its rows are', () => {
  // the venue's rows come second: they are used, never the first location's
  const pars = stage('Item,Site,Par level\nMozzarella,Leeds,40\nMozzarella,Joes Pizza,12\nFlour,Leeds,30\nFlour,joes pizza,8\n');
  assert.deepEqual(pars.rows.map((x) => [x.data.item, x.data.site, x.data.par_level]), [['Mozzarella', 'Joes Pizza', 12], ['Flour', 'Joes Pizza', 8]]);
  assert.deepEqual(pars.siteRows, { leftOut: 2, borrowedLeftOut: 0, borrowed: { pars: 0, prices: 0 }, from: [], agreedLeftOut: 0 });
  assert.deepEqual(siteRowsWords(pars.siteRows, SITE.name), ['Where the file has a row for Joes Pizza, that row is used. 2 rows for other sites are left out.']);
  // plain CSV and Nory price lists alike
  const csvPrice = stage('Supplier,Item,Pack price,Site\nBrakes,Mozzarella,50,Leeds\nBrakes,Mozzarella,42,Joes Pizza\n');
  assert.deepEqual(csvPrice.rows.filter((x) => x.kind === 'supplier_item').map((x) => [x.data.item, x.data.pack_price, x.data.site]), [['Mozzarella', 42, 'Joes Pizza']]);
  const noryPrice = stage('Name,Unit,Supplier,Price,Pack size,Location\nMilk,l,Brakes,5,1 x 1l,Leeds\nMilk,l,Brakes,6.5,1 x 1l,Joes Pizza\n', { source: 'nory' });
  assert.deepEqual(noryPrice.rows.filter((x) => x.kind === 'supplier_item').map((x) => [x.data.item, x.data.pack_price, x.data.site]), [['Milk', 6.5, 'Joes Pizza']]);
  const mmPars = stage('Item Name,Buyer Name,Par Level\nMilk,Leeds,10\nMilk,Joes Pizza,20\n', { source: 'marketman' });
  assert.deepEqual(mmPars.rows.filter((x) => x.kind === 'par').map((x) => [x.data.item, x.data.par_level]), [['Milk', 20]]);
  // a row that names no site is the venue's too
  const blank = stage('Item,Site,Par level\nFlour,Leeds,10\nFlour,,7\n');
  assert.deepEqual(blank.rows.map((x) => x.data.par_level), [7]);
  // the venue's rows win over another site's even for a field they leave empty: never mixed
  const mixed = stage('Item,Site,Par level,Reorder point\nFlour,Leeds,10,4\nFlour,Joes Pizza,8,\n');
  assert.deepEqual(mixed.rows.map((x) => [x.data.par_level, x.data.reorder_point]), [[8, null]]);
  // no row for the venue: the FIRST site's rows (never another site's filling in), and it is said
  const borrowed = stage('Supplier,Item,Pack price,Site\nBrakes,Milk,5,Leeds\nBrakes,Milk,6.5,York\nBrakes,Eggs,2,York\n');
  assert.deepEqual(borrowed.rows.filter((x) => x.kind === 'supplier_item').map((x) => [x.data.item, x.data.pack_price]), [['Milk', 5], ['Eggs', 2]]);
  assert.deepEqual(siteRowsWords(borrowed.siteRows, SITE.name), ['2 prices have no row for Joes Pizza, so the row of the first site the file names is used: "Leeds" and "York". 1 row for another site is left out. Check them after the import.']);
  // a file for this site alone says nothing
  assert.deepEqual(siteRowsWords(stage('Item,Par level\nFlour,10\n').siteRows, SITE.name), []);
  for (const w of [...siteRowsWords(pars.siteRows, SITE.name), ...siteRowsWords(borrowed.siteRows, SITE.name)]) assert.doesNotMatch(w, /[\u2013\u2014]|\btill\b/i);
  // the check screen shows it
  const modal = read('backoffice/sections/stock/items/ImportModal.jsx');
  assert.match(modal, /setSiteRows\(\{ lines: siteRowsWords\(read\.siteRows, oneSite\.name\), borrowed: /);
  assert.match(modal, /<Notice tone=\{siteRows\.borrowed \? 'warn' : 'info'\}>\{siteRows\.lines\.map/);
});

test('Import file: a one site price list with agreed terms keeps its prices and leaves the terms out, in words; the hint is not shown', () => {
  // no one site screen has the Accept price changes box, so every one site supplier accepts price changes and
  // the database check (20270128b) would refuse a row with terms, pointing at a box the manager cannot find
  const r = stage('Supplier,Item,Pack price,Agreed until,Allowed difference %\nBrakes,Flour,12.50,31/03/2027,5\nBrakes,Milk,4,,\nBrakes,Eggs,2,,3\n');
  const prices = r.rows.filter((x) => x.kind === 'supplier_item');
  assert.deepEqual(prices.map((x) => [x.data.item, x.data.pack_price, x.data.site]), [['Flour', 12.5, 'Joes Pizza'], ['Milk', 4, 'Joes Pizza'], ['Eggs', 2, 'Joes Pizza']], 'every price goes in');
  for (const x of prices) {
    assert.equal('agreed_until' in x.data, false, `${x.data.item}: no Agreed until staged`);
    assert.equal('allowed_diff_pct' in x.data, false, `${x.data.item}: no Allowed difference % staged`);
  }
  assert.equal(agreedRowCount(r.rows), 0, 'the check step promises nothing about agreed terms');
  assert.equal(r.siteRows.agreedLeftOut, 2);
  assert.deepEqual(siteRowsWords(r.siteRows, SITE.name), ['A company with one site has no supplier with agreed prices, so Agreed until and Allowed difference % are left out for 2 packs. The prices go in as usual.']);
  assert.deepEqual(siteRowsWords({ agreedLeftOut: 1 }, SITE.name), ['A company with one site has no supplier with agreed prices, so Agreed until and Allowed difference % are left out for 1 pack. The prices go in as usual.']);
  for (const w of siteRowsWords(r.siteRows, SITE.name)) assert.doesNotMatch(w, /[\u2013\u2014]|\btill\b/i);
  // a many sites company keeps the terms exactly as before
  const many = parseCsv('Supplier,Item,Pack price,Agreed until,Allowed difference %\nBrakes,Flour,12.50,31/03/2027,5\n');
  const m = stageFile(mapFile(many, { source: 'csv' }), { siteIdByName: [SITE, { id: '22222222-2222-4222-8222-222222222222', name: 'York' }] });
  const si = m.rows.find((x) => x.kind === 'supplier_item');
  assert.equal(si.data.agreed_until, '2027-03-31');
  assert.equal(si.data.allowed_diff_pct, 5);
  assert.equal(agreedRowCount(m.rows), 1);
  // the pop up never points a one site company at the Accept price changes box
  const modal = read('backoffice/sections/stock/items/ImportModal.jsx');
  assert.match(modal, /const takesPrices = !oneSite && \(!kind \|\| importKey\(kind\) === 'supplier_items'\);/);
  assert.match(modal, /\{takesPrices && <div style=\{\{ \.\.\.ui\.sub, marginTop: 6 \}\}>\{AGREED_HINT\}<\/div>\}/);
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
  assert.match(modal, /const mapped = mapFile\(table, \{ source: src, kinds: wanted, oneSite: oneSite \|\| false \}\);/, 'the site itself, so its own rows can win');
  assert.match(modal, /stageFile\(kept, \{ siteIdByName: sc\.sites, currency: unitPicks\.code, oneSite, portionsLive \}\)/);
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
  assert.equal(words.Coke, 'Row 3: Coke: 2 POS products are called Coke. Rename one of them on the POS, then choose the file again.');
  assert.equal(words.Pizza, 'Row 4: Pizza: Pizza is sold in sizes on the POS. Make a recipe for each size, named as Produce > Recipes shows it, like Pizza Small.');
  assert.match(words['Garlic bread'], /^Row 6: Garlic bread: no POS product has this name\. Add a POS item column/, 'an archived product is not a match');
  assert.match(words.Hawaiian, /^Row 8: Hawaiian: no POS product is called Hawaii\. Correct the POS item, or leave it empty/);
  for (const w of Object.values(words)) assert.doesNotMatch(w, /[\u2013\u2014]|\btill\b/i);
  for (const w of Object.values(words)) assert.doesNotMatch(w, /product's id/, 'never a product id: no screen shows one');
  // other rows pass untouched
  const items = stage('Name,Unit\nFlour,kg\n').rows;
  assert.deepEqual(linkDishes(items, PRODUCTS), { rows: items, blockers: [], linked: 0, replaces: [] });
});

// Two pizzas, each with sizes made by '+ Add size' (children with their own short names), as a pizza or
// coffee venue has them. Produce > Recipes shows them as 'Margherita Small', 'Margherita Large' ...
const SIZED = [
  { id: 'mar', name: 'Margherita' }, { id: 'mar-s', name: 'Small', parentId: 'mar' }, { id: 'mar-l', name: 'Large', parentId: 'mar' },
  { id: 'pep', name: 'Pepperoni' }, { id: 'pep-s', name: 'Small', parentId: 'pep' }, { id: 'pep-l', name: 'Large', parentId: 'pep' },
  { id: 'lat', name: 'Latte' }, { id: 'lat-r', name: 'Latte Regular', parentId: 'lat' },
];

test('Import dishes: a size is found by the name Produce > Recipes shows (Margherita Large), even when two pizzas share size names', () => {
  // the same rule as the Recipes screen (RecipesSite menuMeta.label)
  const byId = new Map(SIZED.map((m) => [m.id, m]));
  assert.deepEqual(SIZED.filter((m) => m.parentId).map((m) => recipesName(m, byId)), ['Margherita Small', 'Margherita Large', 'Pepperoni Small', 'Pepperoni Large', 'Latte Regular']);
  const recipesSite = read('backoffice/sections/produce/RecipesSite.jsx');
  assert.match(recipesSite, /return n\.toLowerCase\(\)\.startsWith\(\(p\.name \|\| ''\)\.toLowerCase\(\)\) \? n : `\$\{p\.name\} \$\{n\}`\.trim\(\);/, 'Recipes still names a size this way');
  const r = stage('Recipe,Ingredient,Qty,Unit,POS item\nMargherita Large,Flour,0.3,kg,\nPepperoni Small,Flour,0.2,kg,\nBig one,Flour,0.3,kg,Pepperoni Large\nLatte Regular,Milk,0.2,l,\n');
  const d = linkDishes(r.rows, SIZED);
  assert.deepEqual(d.blockers, [], 'every size links');
  assert.deepEqual(d.rows.map((x) => [x.data.name, x.data.till_product]), [['Margherita Large', 'mar-l'], ['Pepperoni Small', 'pep-s'], ['Big one', 'pep-l'], ['Latte Regular', 'lat-r']]);
  assert.equal(d.linked, 3);
  // a product that already has a recipe of another name is said by the name Recipes shows
  const rep = linkDishes(r.rows, SIZED, { current: { 'mar-l': 'Old margherita' } }).replaces;
  assert.deepEqual(rep.map(replaceWords), ['Row 2: Margherita Large replaces Old margherita as the recipe of the POS product Margherita Large.']);
});

test('Import dishes: the words for a sized dish lead to a name that works, never round in a circle', () => {
  const r = stage('Recipe,Ingredient,Qty,Unit,POS item\nMargherita,Flour,0.3,kg,\nX,Flour,0.3,kg,Large\nLarge,Flour,0.3,kg,\n');
  const d = linkDishes(r.rows, SIZED);
  const words = d.blockers.map(blockerWords);
  assert.deepEqual(words, [
    'Row 2: Margherita: Margherita is sold in sizes on the POS. Make a recipe for each size, named as Produce > Recipes shows it, like Margherita Small.',
    'Row 3: X: 2 POS products are called Large: Margherita Large and Pepperoni Large. Put the name Produce > Recipes shows, like Margherita Large, in the POS item column.',
    'Row 4: Large: 2 POS products are called Large: Margherita Large and Pepperoni Large. Put the name Produce > Recipes shows, like Margherita Large, in the POS item column.',
  ]);
  // and doing what the words say links it
  const fixed = stage('Recipe,Ingredient,Qty,Unit,POS item\nMargherita Small,Flour,0.3,kg,\nX,Flour,0.3,kg,Margherita Large\n');
  const ok = linkDishes(fixed.rows, SIZED);
  assert.deepEqual(ok.blockers, []);
  assert.deepEqual(ok.rows.map((x) => x.data.till_product), ['mar-s', 'mar-l']);
  // a size whose own name is used alone still links when it is the only one called that
  assert.equal(linkDishes(stage('Recipe,Ingredient,Qty,Unit,POS item\nX,Flour,1,kg,Large\n').rows, SIZED.slice(0, 3)).rows[0].data.till_product, 'mar-l');
  for (const w of words) { assert.doesNotMatch(w, /[\u2013\u2014]|\btill\b/i); assert.doesNotMatch(w, /product's id/); }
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

test('Deliveries: one site gets the board with no Site column and no kitchen group, and Receive opens the one receive panel', () => {
  const board = read('backoffice/sections/purchasing/StockDeliveries.jsx');
  assert.match(board, /const one = !sc\.multi;/);
  assert.match(board, /\{!one && <Td strong>\{r\.site_name \|\| sc\.siteName\(r\.location_id\)\}<\/Td>\}/);
  assert.match(board, /<thead><tr>\{!one && <Th>Site<\/Th>\}/);
  assert.match(board, /\{!one && !loading && board\.rows\.kitchen\.length > 0 && \(/, 'one site has no central kitchen group');
  assert.match(board, /one \? 'What is due today, what is coming and what is late\.' : 'What is due at every site today, what is coming and what is late\.'/);
  // the one way to receive (oneWayToReceive.test.js has the whole proof): no per screen switch of rules
  assert.match(board, /<ReceivePanel po=\{receiving\} onDone=/);
  assert.doesNotMatch(board, /pickArea/);
  const panel = read('backoffice/sections/purchasing/ReceivePanel.jsx');
  assert.match(panel, /export default function ReceivePanel\(\{ po, onDone, onClose \}\)/);
  assert.match(panel, /stockApi\.saveCreditRequest\(/, 'Not coming on a short line raises a credit request');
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
