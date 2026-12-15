// src/lib/stock/oneSiteImportAndPurchasing.test.js
//
// 14 Dec 2026 (owner's rule: no feature only for many sites). Two gaps closed for a ONE SITE company:
//   1. Stock items has Import (both choices, the check step, the running strip), for a login that may
//      change stock items. Same ImportModal and ImportRunningStrip as the many sites list.
//   2. Purchasing > Due to order, Credits and Budgets open. Deliveries stays multi site only: it is a
//      second way to receive an order beside Orders > Accept delivery, with different rules.
// The pure rules are run; the screens are pinned by their source text (the repo's way for JSX).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { canOpenRoute, stockAccessOf, filterNav, NAV_IA } from '../boSections.js';
import { oneSiteScope, scopeAnswer, canEditCompany } from './siteScope.js';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const owner = { role: 'owner', sections: null };
const ONE = stockAccessOf({ ...oneSiteScope('a', { failed: false }), level: 'all' });
const MULTI = stockAccessOf({ multi: true, level: 'all', sites: [{ id: 'a' }, { id: 'b' }], kitchens: [], sections: null });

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
  assert.match(modal, /supplier = null, hideSites = false, onClose/);
  assert.match(modal, /\{step === 'check' && !hideSites && \(\n\s+<Field label="Sites"/);
  assert.match(read('backoffice/sections/stock/items/OneSiteStockItems.jsx'), /<ImportModal orgId=\{orgId\} sites=\{sites\} source=\{source\} hideSites /);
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

// ── Gap 2: the four Purchasing screens ────────────────────────────────────────────────────────────

test('Gates: Due to order, Credits and Budgets open for one site once the scope has loaded; Deliveries does not', () => {
  for (const id of ['due-to-order', 'credits', 'budgets']) {
    assert.equal(canOpenRoute(id, { ...owner, stock: ONE }), true, `${id}: one site`);
    assert.equal(canOpenRoute(id, { ...owner, stock: MULTI }), true, `${id}: many sites unchanged`);
    assert.equal(canOpenRoute(id, { ...owner, stock: stockAccessOf(null) }), false, `${id}: while loading`);
    assert.equal(canOpenRoute(id, { role: 'manager', sections: ['purchasing'], stock: ONE }), true, `${id}: a buyer`);
    assert.equal(canOpenRoute(id, { role: 'manager', sections: ['reports'], stock: ONE }), false, `${id}: no Purchasing section`);
  }
  assert.equal(canOpenRoute('stock-deliveries', { ...owner, stock: ONE }), false, 'Deliveries: one site stays closed');
  assert.equal(canOpenRoute('stock-deliveries', { ...owner, stock: MULTI }), true, 'Deliveries: many sites unchanged');
  const kids = filterNav(NAV_IA, { ...owner, stock: ONE }).find((r) => r.label === 'Purchasing').children.map((c) => c[0]);
  assert.deepEqual(kids, ['order-pad', 'due-to-order', 'forecast', 'suppliers', 'purchase-orders', 'invoices', 'credits', 'price-changes', 'budgets']);
});

test('Deliveries: stays closed because it would be a second way to receive an order with different rules', () => {
  const panel = read('backoffice/sections/purchasing/ReceivePanel.jsx');
  const orders = read('backoffice/sections/purchasing/PurchaseOrdersSite.jsx');
  assert.match(panel, /receivePurchaseOrder\(po\.po_id, loc, receipts\)/, 'Deliveries: no landing area passed');
  assert.match(panel, /ACCEPT_MAX_C/, 'Deliveries: temperature turn away rule');
  assert.match(orders, /receivePurchaseOrder\(draft\.id, locId, receipts, \{ areaId: landArea \|\| null \}\)/, 'Orders: lands in an area the person picks');
  assert.doesNotMatch(orders, /ACCEPT_MAX_C/, 'Orders: no temperature rule');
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

test('the database behind the three opened screens has no multi site check (read scope and guard only)', () => {
  const sql = fs.readFileSync(new URL('../../../supabase/migrations/20261027a_OPS_stock_native_3.sql', import.meta.url), 'utf8');
  for (const fn of ['stock_due_to_order', 'stock_credits_page', 'stock_budget_board', 'stock_save_budget', 'stock_save_credit_request', 'stock_save_credit_note', 'stock_credit_set_status']) {
    const at = sql.indexOf(`create or replace function public.${fn}(`);
    assert.ok(at > 0, fn);
    const body = sql.slice(at, sql.indexOf('$fn$;', sql.indexOf('as $fn$', at)));
    assert.doesNotMatch(body, /stock_co__multi|A one site company/, `${fn} does not refuse a one site company`);
  }
});
