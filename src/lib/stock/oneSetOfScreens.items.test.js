// oneSetOfScreens.items.test.js (5.12.318, owner's rule 16 Dec 2026: "we need all functions available
// across all companies even if it's a single site").
//
// Inventory > Stock items, for a ONE SITE company (sc.company true, sc.multi false):
//  1. nothing on a company screen is hidden or refused because the company has one site, unless it needs
//     a second one. Every such line is read from the source and must be on the short list below, each with
//     its reason. A new one fails this test until somebody writes down why;
//  2. the screens are drawn (node, the database and the store replaced by quiet stand ins) and what a
//     person reads never names another site, a company price, head office or a list of one site;
//  3. what the older one site screen did is on the company screens;
//  4. the rules behind it (oneSiteItem.js), with a stand in for the save functions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createElement as h } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import * as O from './oneSiteItem.js';
import * as L from './itemListRules.js';
import { changeWords, queuedNote } from './itemPageRules.js';
import { scopeAnswer, scopeFromRpc } from './siteScope.js';

const SRC = new URL('../../', import.meta.url);
const STOCK = 'backoffice/sections/stock/';
const ITEMS = `${STOCK}items/`;
const read = (p) => fs.readFileSync(new URL(p, SRC), 'utf8');

// ── 1. what a one site company does not get, and why ─────────────────────────────────────────────────

// the older screen, for a scope that could not be read, and the screens that are only about other sites
const NOT_SHOWN_FOR_ONE = {
  'OneSiteStockItems.jsx': 'the older screen: only for a scope that could not be read',
  'StockItemsSplit.jsx': 'the older screen: only for a scope that could not be read',
  'ItemSitesTab.jsx': 'one block a site: ThisSiteTab.jsx is the same fields for one site',
  'SitesGrid.jsx': 'a grid of sites',
  'SitesPopover.jsx': 'which sites stock it',
  'AddToSitesModal.jsx': 'adds an item to another site',
  'RemoveFromSitesModal.jsx': 'takes an item off some sites (with one site that is Archive)',
  'CopySiteModal.jsx': 'copies one site to another',
  'UntickChoiceModal.jsx': 'taking an item off one of several sites (This site has Stop ordering, and Archive)',
};
// every line that leaves something out for one site: [file, the code, the reason]
const LEFT_OUT = [
  ['CompanyItemList.jsx', '{!one && row.local_location_id && <Pill', 'Local means other sites do not have it'],
  ['CompanyItemList.jsx', '{editor && sc.multi && <Btn onClick={() => setModal({ kind: \'copy_site\' })}>', 'copies another site'],
  ['CompanyItemList.jsx', '{(editor || sc.multi) && <Btn kind="primary" onClick={addItem}>', 'a login that cannot change Inventory has no local item to add instead'],
  ['ItemPage.jsx', 'const isLocal = sc.multi && (', 'Local, and Make it a company item, are about other sites'],
  ['ItemPage.jsx', "const where = sc.multi ? sitesText(", 'which sites stock it'],
  ['ItemDetailsTab.jsx', 'const allergenLine = sc.multi ? factsLine(detail) : null;', 'the chips stay: with one site they can always be changed here'],
  ['ItemPacksTab.jsx', '{sc.multi && <div style={{ ...ui.sub, marginTop: 12 }}>Packs are company wide', 'says every site shares the packs'],
  ['ItemUsedInTab.jsx', '{sc.multi && <Th>Sites where it is on</Th>}', 'a Sites column'],
  ['ItemUsedInTab.jsx', '{sc.multi && <Td>{whereOn(row)}</Td>}', 'a Sites column'],
  ['ItemUsedInTab.jsx', 'if (here && sc.multi) sc.setChoice(', 'moves the site picker'],
  ['ItemSuppliersTab.jsx', "{!one && s.local_location_id ? ' (local)' : ''}", 'Local means other sites do not have it'],
  ['ItemSuppliersTab.jsx', '{!one && <Th>Their name</Th>}', 'moved: it sits under the supplier for one site'],
  ['ItemSuppliersTab.jsx', '{!one && <Th>SKU</Th>}', 'moved: under the supplier'],
  ['ItemSuppliersTab.jsx', '{!one && <Th>Pack</Th>}', 'moved: under the price'],
  ['ItemSuppliersTab.jsx', '{!one && <Th>Next price</Th>}', 'moved: under the price'],
  ['ItemSuppliersTab.jsx', '{!one && <Td grey={!p.next}>', 'moved: under the price'],
  ['ItemSuppliersTab.jsx', '{!one && <Th>Status</Th>}', 'moved: Paused sits beside the supplier'],
  ['ItemSuppliersTab.jsx', '{!one && <Td>{si.supplier_product_name', 'moved: under the supplier'],
  ['ItemSuppliersTab.jsx', "{!one && <Td>{si.sku || ''}</Td>}", 'moved: under the supplier'],
  ['ItemSuppliersTab.jsx', '{!one && <Td>{packWords(si)}</Td>}', 'moved: under the price'],
  ['ItemSuppliersTab.jsx', '{!one && <Td>{si.paused ? ', 'moved: Paused sits beside the supplier'],
  ['ItemSuppliersTab.jsx', '(!one && partial) ||', 'these words count the sites still to catch up'],
  ['ItemSuppliersTab.jsx', "!one && partial ? 'warning'", 'these words count the sites still to catch up'],
  ['ItemSuppliersTab.jsx', '{!one && <div style={ui.sub}>The price here is the company price.', 'the company price and a price at one site'],
  ['DimensionTab.jsx', 'const partial = sc.multi ? r.data?.partial || null : null;', 'these words count the sites still to catch up'],
  ['AddItemModal.jsx', '{!local && !one && (', 'the Sites choice'],
  ['CloneItemModal.jsx', '{!one && <Field label="Sites"', 'the Sites choice'],
  ['CloneItemModal.jsx', 'const mainNew = !one && item.main_supplier_item_id ?', 'with one site the main supplier is set as its pack is copied'],
  ['MakeNewItemModal.jsx', '{!one && <Field label="Sites"', 'the Sites choice'],
  ['SetParModal.jsx', '{!single && <div style={{ marginBottom: 12 }}>', 'one par for every site, or one per site'],
  ['SetParModal.jsx', '{!single && <Field label="Sites">', 'the Sites choice'],
  ['PauseModal.jsx', 'const canEverywhere = sc.multi && ', 'at chosen sites, or everywhere'],
  ['PauseModal.jsx', "{!one && where === 'sites' && (", 'the Sites choice'],
  ['ChangePricesModal.jsx', '{!one && <Segmented value={which}', 'the company price, or the price at chosen sites'],
  ['ChangePricesModal.jsx', "{!one && which === 'sites' && <SiteChecklist", 'the Sites choice'],
  ['ChangePricesModal.jsx', '{!one && <Th>Where</Th>}', 'a Sites column'],
  ['ChangePricesModal.jsx', '{!one && <Td>{siteName(r.location_id)}</Td>}', 'a Sites column'],
  ['ImportNotesPanel.jsx', 'sc.multi ? NOTE_HEADERS : NOTE_HEADERS.filter(', 'the Site column of the download'],
  ['CompanyItemList.jsx', 'grey={!one && link?.price_here == null}', 'grey means it follows the company price'],
  ['CompanyItemList.jsx', 'strong={!one && link?.price_here != null}', 'bold means a price of this site alone'],
];
// choosing words or a value is not leaving anything out: the many sites side of `one ? a : b`
const GATES = [
  /(?:!one|!single|sc\.multi)\s*&&/g,                        // shown only with many sites
  /(?:&&|\|\|)\s*(?:!one|!single|sc\.multi)(?=\W)/g,
  /sc\.multi\s*\?(?:[^\n?]|\?\.)*?:\s*(?:null|''|\[\]|undefined)(?=\W)/g,                               // nothing for one site
  /(?:!sc\.multi|\bone\b|\bsingle\b)\s*\?\s*(?:null|''|\[\])\s*:/g,
  /sc\.multi\s*\?[^\n]*\.filter\(/g,                                                        // fewer for one site
  /if \(!sc\.multi\)|if \((?:one|single)\) return|disabled=\{[^}]*\b(?:one|single|sc\.multi)\b/g, // sent away, or greyed
];
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' ')).replace(/(^|\s)\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, ' '));

test('nothing on the Stock items screens is kept from a one site company, except what needs a second site', () => {
  const used = new Set();
  const files = fs.readdirSync(new URL(ITEMS, SRC)).filter((f) => f.endsWith('.jsx') && !NOT_SHOWN_FOR_ONE[f]);
  assert.ok(files.length > 20, 'the screens are there to read');
  for (const f of files) {
    const src = code(read(ITEMS + f));
    const allowed = LEFT_OUT.filter(([file]) => file === f);
    for (const [, line] of allowed) assert.ok(src.includes(line), `${f}: this line of the list is gone, take it off: ${line}`);
    for (const re of GATES) {
      for (const m of src.matchAll(re)) {
        const at = m.index;
        const hit = allowed.find(([, line]) => { let i = src.indexOf(line); while (i >= 0) { if (at >= i - 12 && at <= i + line.length) return true; i = src.indexOf(line, i + 1); } return false; });
        const where = `${f}:${src.slice(0, at).split('\n').length}`;
        if (hit) { used.add(hit); continue; }
        // the login's own rule, words, and one site's own reads are not a refusal
        const line = src.split('\n')[src.slice(0, at).split('\n').length - 1];
        const fine = [
          /\(one \? !editor : !sc\.canEditSite\(/,                       // the login's section
          /one && made && !mainSi \? null/,                             // a made item says Made here, not "no supplier yet"
          /const oneSite = \(hideSites \|\| !sc\.multi\) &&/,           // Import read for the one site
          /const mayImport = allowKinds \|\| \(sc\.multi \? null/,      // null: every kind
          /const notes = given && !sc\.multi &&/,                       // a note never names the one site
          /const onAt = one && filt\.archived \? ''/,                   // Archived shows MORE for one site
        ].some((r) => r.test(line));
        assert.ok(fine, `${where}: a one site company does not get this. Open it, or add the line here with the reason it needs a second site:\n${line.trim()}`);
      }
    }
  }
  assert.deepEqual(LEFT_OUT.filter((x) => !used.has(x)).map((x) => `${x[0]}: ${x[1]}`), [], 'every line of the list is still a gate');
});

test('the router, the tabs, the bulk bar and the chips: one set for every company', () => {
  assert.doesNotMatch(code(read('backoffice/sections/StockItems.jsx')), /sc\.multi/);
  const gone = L.bulkActions(true).filter((a) => !L.bulkActions(false).some((b) => b.kind === a.kind)).map((a) => a.kind);
  assert.deepEqual(gone, ['add_sites', 'remove_sites'], 'only the two that are about other sites');
  assert.deepEqual(L.filterChips(false).map((c) => c.label), ['Paused', 'Running out', 'Archived']);
  assert.equal(L.filterChips(true).length, 4);
});

// ── 2. the screens, drawn ────────────────────────────────────────────────────────────────────────────

const require = createRequire(import.meta.url);
let transformSync = null;
try { ({ transformSync } = require('rolldown/experimental')); } catch { transformSync = null; }
const STUBBED = ['store/index.js', 'lib/supabase.js', 'lib/locationTime.js', 'lib/saveHealth.js', 'lib/stock/data.js', 'lib/stock/counts.js', 'lib/stock/areas.js', 'lib/stock/recipes.js', 'lib/stock/siteItemReads.js'];
const SPECIAL = { getActiveLocationSync: "() => 'site-1'", useStore: '(sel) => (typeof sel === "function" ? sel(STATE) : STATE)', supabase: 'null', isMock: 'true' };
const exportNames = (text) => [...new Set([
  ...[...text.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm)].map((m) => m[1]),
  ...[...text.matchAll(/^export\s*\{([^}]*)\}/gm)].flatMap((m) => m[1].split(',').map((p) => p.trim().split(/\s+as\s+/).pop().trim()).filter(Boolean)),
])];
const stub = (path) => `const STATE = { showToast: () => {}, taxRates: [{ id: 't', rate: 0.2, name: 'VAT', active: true }], menuItems: [], locationConfig: null };\n${
  exportNames(fs.readFileSync(path, 'utf8')).map((n) => `export const ${n} = ${SPECIAL[n] || '(...a) => Promise.resolve({ data: [], error: null })'};`).join('\n')}\n`;
const isFile = (u) => { try { return fs.statSync(fileURLToPath(u)).isFile(); } catch { return false; } };
if (transformSync) {
  registerHooks({
    resolve(specifier, context, next) {
      if (specifier.startsWith('.') && context.parentURL?.startsWith(SRC.href)) {
        const base = new URL(specifier, context.parentURL);
        if (base.href === `${SRC.href}backoffice/StockScope` || base.href === `${SRC.href}backoffice/StockScope.jsx`) return { url: 'stub:scope', shortCircuit: true };
        for (const ext of ['', '.js', '.jsx', '/index.js', '/index.jsx']) { const u = new URL(base.href + ext); if (isFile(u)) return { url: u.href, shortCircuit: true }; }
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (url === 'stub:scope') return { format: 'module', source: 'export const useStockScope = () => globalThis.__sc; export const StockSiteGate = ({ children }) => children(null);', shortCircuit: true };
      if (url.startsWith(SRC.href) && /\.jsx?$/.test(url)) {
        const path = fileURLToPath(url);
        if (STUBBED.includes(url.slice(SRC.href.length))) return { format: 'module', source: stub(path), shortCircuit: true };
        const text = fs.readFileSync(path, 'utf8').replace(/import\.meta\.env/g, '({})');
        if (!path.endsWith('.jsx')) return { format: 'module', source: text, shortCircuit: true };
        const out = transformSync(path, text, { jsx: { runtime: 'automatic' } });
        if (out.errors?.length) throw new Error(`${path}: ${out.errors.map((e) => e.message).join('; ')}`);
        return { format: 'module', source: out.code, shortCircuit: true };
      }
      return next(url, context);
    },
  });
}

const S1 = 'site-1';
const S2 = 'site-2';
const site = (id, name) => ({ id, name, status: 'active', currency: 'GBP' });
const scopeOf = (sites, access) => ({
  ...scopeAnswer({ scope: scopeFromRpc({ org_id: 'org-1', home_site: S1, open_count: sites.length, multi: sites.length > 1, level: 'all', sites }, S1), homeId: S1, access }),
  canOpen: () => true, canOpenReports: true, go() {}, setChoice() {}, peekOpen: () => null, takeOpen: () => null, openReport() {}, askWhichSite: async () => S1, setShowClosed() {}, showClosed: false,
});
const OWNER = { role: 'owner', sections: null };
const ONE = scopeOf([site(S1, 'North Street')], OWNER);
const MANY = scopeOf([site(S1, 'North Street'), site(S2, 'South Street')], OWNER);
const VIEWER = scopeOf([site(S1, 'North Street')], { role: 'manager', sections: ['reports'] });

const siteRowOf = (id, extra = {}) => ({
  location_id: id, name: id === S1 ? 'North Street' : 'South Street', site_item_id: `si-${id}`, on_here: true, paused: false, supply_mode: 'bought', counted_here: true, stop_ordering_at: null,
  is_sellable: false, on_hand: 8000, current_cost: 0.000725, par_level: 12000, reorder_point: 10000, min_level: null, area_id: 'ar-1', area_name: 'Fridge', row_version: 4, price_here: 8.7, unit_price: 0.000725,
  supplier_here: { supplier_item_id: 'sp-1', supplier_name: 'Northern Dairies' }, last_paid: { unit_cost: 0.0007, at: '2026-12-01T09:00:00Z' }, recipes_here: 1, recipe_names_here: ['Latte'],
  can_order_suppliers: [{ supplier_item_id: 'sp-1', supplier_name: 'Northern Dairies' }, { supplier_item_id: 'sp-2', supplier_name: 'Vale Foods' }], ...extra,
});
const pack = (id, supplier, extra = {}) => ({
  id, item_id: 'it-1', supplier_id: `s-${id}`, supplier_name: supplier, pack_description: 'Case', pack_qty: 1, inner_qty: 12000, inner_unit: 'ml', pack_price: 8.28, unit_price: 0.00069, currency: 'GBP',
  price_includes_tax: false, purchase_vat_rate: null, paused: false, row_version: 3, facts: { allergens: ['milk'], may_contain: [], diets: [], ingredients_text: null, nutrition: null, checked_at: null },
  sites: [{ location_id: S1, price_here: id === 'sp-1' ? 8.7 : null, price: id === 'sp-1' ? 8.7 : 8.28, unit_price: id === 'sp-1' ? 0.000725 : 0.00069 }], ...extra,
});
const detail = (extra = {}, row = {}) => ({
  item: { id: 'it-1', org_id: 'org-1', name: 'Whole milk', category_id: 'c-1', category_name: 'Dairy', type: 'drink', base_unit: 'ml', allergens: ['milk'], main_supplier_item_id: 'sp-1', purchase_vat_rate: null, row_version: 7, notes: 'Top shelf', ...extra },
  row_version: 7, unit_locked: true, count_pack: { id: 'p-1', name: 'Bottle', qty_in_base: 2000 },
  packs: [{ id: 'p-1', name: 'Bottle', qty_in_base: 2000, is_count_default: true, row_version: 1 }, { id: 'p-2', name: 'Case', qty_in_base: 12000, parent_pack_id: 'p-1', is_purchase_default: true, row_version: 1 }],
  bridges: [], supplier_items: [pack('sp-1', 'Northern Dairies', { supplier_product_name: 'Semi skimmed 2 l', sku: 'ND-77', next_price: null, sites: [{ location_id: S1, price_here: 8.7, price: 8.7, unit_price: 0.000725, next_price: { price: 9, from_day: '2027-01-05' } }] }), pack('sp-2', 'Vale Foods', { paused: true, facts: { allergens: ['milk', 'nuts'], may_contain: [], diets: [] } })],
  facts: { source: 'supplier_items', differ: true, from: [{ supplier_item_id: 'sp-1', supplier_name: 'Northern Dairies', allergens: ['milk'], sites_on: 1 }, { supplier_item_id: 'sp-2', supplier_name: 'Vale Foods', allergens: ['milk', 'nuts'], sites_on: 1 }] },
  sites: [siteRowOf(S1, row)],
});
const listRow = {
  id: 'it-1', name: 'Whole milk', category: 'Dairy', type: 'drink', base_unit: 'ml', row_version: 7, count_pack: { name: 'Bottle', qty_in_base: 2000 }, paused: { from: '2026-12-01', until: '2026-12-24' }, stock_value: 5.8,
  main: { supplier_item_id: 'sp-1', supplier_name: 'Northern Dairies', pack_price: 8.28, pack_description: 'Case', currency: 'GBP' }, sites: [{ location_id: S1, site_item_id: 'si-site-1', on: true, price_here: 8.7, unit_price: 0.000725, unit_cost: 0.000725, on_hand: 8000, par_level: 12000, reorder_point: 10000, supplier_here: { supplier_item_id: 'sp-1', supplier_name: 'Northern Dairies' } }],
};
const noop = () => {};
const list = [{ ...site(S1, 'North Street') }];
// [name, file, props, words it must say]. Each is drawn for one site, and again for many.
const SCREENS = [
  ['the list', 'CompanyItemList.jsx', { orgCtx: {}, onOpen: noop }, ['What you stock, what you pay for it, and how much you hold.', 'Import', 'Export', 'Categories', 'Start a count', '+ Add item', 'See the report', 'Running out', 'Archived']],
  ['Details', 'ItemDetailsTab.jsx', { detail: detail(), editable: true, homeSiteId: S1 }, ['Accounting group', 'Locked: it has stock, counts, pars or orders on it.', 'Top shelf', 'What is in it', 'Save']],
  ['Packs', 'ItemPacksTab.jsx', { detail: detail(), editable: true, homeSiteId: S1 }, ['1 Bottle', 'Unit bridges']],
  ['Suppliers', 'ItemSuppliersTab.jsx', { detail: detail(), editable: true, homeSiteId: S1 }, ['>Price<', '£1.45 a bottle', '£8.70 for Case', 'Semi skimmed 2 l, ND-77', '£1.50 from 5 Jan', '>Paused<', 'so each one says what is in it.', 'Make it a new item', '+ Add another supplier']],
  ['no supplier', 'ItemSuppliersTab.jsx', { detail: { ...detail({ main_supplier_item_id: null }), supplier_items: [], facts: null }, editable: true, homeSiteId: S1 }, ['+ Add a supplier']],
  ['This site', 'ThisSiteTab.jsx', { detail: detail(), siteId: S1, siteExtra: { storage_location: 'Back fridge' }, onTab: noop }, ['How you buy it', 'for Case, £1.45 a bottle', 'value="8.70"', 'Last paid', 'Purchased or made', 'Track this item', 'Sold directly', 'Paused',
    'Stop ordering, run out', 'Set count (how much you have now)', 'Update stock', 'Par level (Bottle)', 'Reorder at (Bottle)', 'Min (Bottle)', 'Par by day', 'Movement history', 'Stock value']],
  ['This site, a made item', 'ThisSiteTab.jsx', { detail: detail({}, { supply_mode: 'batches', can_order_suppliers: [], supplier_here: null }), siteId: S1 }, ['Its recipe is on the Recipe tab.', 'Make more when below (Bottle)']],
  ['This site, running out', 'ThisSiteTab.jsx', { detail: detail({}, { stop_ordering_at: '2026-12-01T00:00:00Z' }), siteId: S1 }, ['Running out: it is not ordered any more.', 'Order it again']],
  ['This site, archived', 'ThisSiteTab.jsx', { detail: detail({ archived_at: '2026-12-01T00:00:00Z' }), siteId: S1 }, ['Whole milk is not in use', 'Bring it back']],
  ['Used in', 'ItemUsedInTab.jsx', { detail: detail() }, ['Recipe', 'Amount']],
  ['Changes', 'ItemChangesTab.jsx', { detail: detail() }, ['No Undo button']],
  ['What is in it', 'WhatIsInIt.jsx', { detail: detail(), supplierItem: pack('sp-1', 'Northern Dairies'), editable: true }, ['Every recipe that uses it gets these facts.', 'May contain', 'Nutrition per 100 g']],
  ['the bulk bar', 'BulkBar.jsx', { count: 2, multi: false, onAction: noop, onClear: noop }, ['2 checked', 'Stop ordering, run out', 'Set par', 'Change category', 'Pause', 'Change prices', 'Archive', 'Export']],
  ['Add item', 'AddItemModal.jsx', { presetSites: [S1] }, ['+ New category', 'Pack people use', 'Purchased or made', 'Allergens']],
  ['Set par', 'SetParModal.jsx', { items: [listRow], sites: list }, ['Set par', 'Leave a box empty to keep what it has.']],
  ['Stop ordering', 'RunOutModal.jsx', { items: [listRow], sites: list }, ['It can no longer be ordered. It stays on the counts until it reaches zero']],
  ['Pause', 'PauseModal.jsx', { items: [listRow], sites: list }, ['Unpause', 'Empty = until you unpause.', 'is not suggested and cannot be ordered.']],
  ['Change prices', 'ChangePricesModal.jsx', { target: { itemIds: ['it-1'] }, sites: list }, ['Up or down by %', 'From a date', 'Show the change']],
  ['Change category', 'ChangeCategoryModal.jsx', { items: [listRow], orgId: 'org-1' }, ['Change category']],
  ['Categories', 'CategoriesModal.jsx', { orgId: 'org-1', onClose: noop }, ['Each category can carry an accounting code and a GP target.', 'Show archived']],
  ['Clone', 'CloneItemModal.jsx', { detail: detail(), sites: list, onClose: noop }, ['A copy of this item with its packs and suppliers.']],
  ['Make it a new item', 'MakeNewItemModal.jsx', { detail: detail(), supplierItem: pack('sp-2', 'Vale Foods'), onClose: noop }, ['Whole milk (Vale Foods)', 'so each one says what is in it']],
  ['Import', 'ImportModal.jsx', { orgId: 'org-1', sites: list, source: 'csv', onClose: noop }, ['Pars need only Item and Par level.', 'Each dish recipe is linked to its POS product']],
];
// what a person never reads in a company with one site
const MANY_SITES_WORDS = /\ball sites\b|every site|each site|at sites|checked sites?\b|chosen sites|company price|company item|company wide|head office|other sites?\b|another site|\d+ (?:of \d+ )?sites\b|1 site\b|copy a site|copy from a site|local item|\(local\)|price here|cost here|supplier here|counted here|stocked here|follows the company|everywhere|no site (?:can|holds)|a site has|a site with|on the sites tab|>Sites?<|North Street/i;
const visible = (html) => html.replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>');

let Sv = null;
const draw = async (file, props, sc) => {
  Sv ||= (await import(new URL('backoffice/kit/svLook.js', SRC).href)).SvLookProvider;
  const C = (await import(new URL(ITEMS + file, SRC).href)).default;
  globalThis.__sc = sc;
  return visible(renderToStaticMarkup(h(Sv, null, h(C, props))));
};

test('drawn for one site: every tool is there, and no word names another site', { skip: transformSync ? false : 'rolldown is not installed' }, async () => {
  for (const [name, file, props, must] of SCREENS) {
    const html = await draw(file, props, ONE);
    for (const w of must) assert.ok(html.includes(w), `${name}: "${w}" is missing`);
    const bad = MANY_SITES_WORDS.exec(html);
    assert.equal(bad, null, `${name}: one site reads "${bad && html.slice(Math.max(0, bad.index - 60), bad.index + 60)}"`);
    assert.doesNotMatch(html, /[–—]/, `${name}: no em or en dash`);
    assert.doesNotMatch(html.replace(/<[^>]*>/g, ' '), /\btick(?:ed|s)?\b|\btill\b/i, `${name}: check, never tick; POS, never till`);
    if (props.sites) assert.doesNotMatch(html, />(?:All|None)</, `${name}: no list of sites with one site in it`);
  }
});

test('drawn for many sites: the words they had are still there', { skip: transformSync ? false : 'rolldown is not installed' }, async () => {
  const two = [site(S1, 'North Street'), site(S2, 'South Street')];
  const many = detail(); many.sites.push(siteRowOf(S2));
  for (const [file, props, must] of [
    ['CompanyItemList.jsx', { orgCtx: {}, onOpen: noop }, ['One company list. The Sites column shows where each item is stocked.', 'Sites grid', 'Copy a site', 'Not at: any site', 'Local']],
    ['ItemSitesTab.jsx', { detail: many }, ['Set par for all checked sites', 'Add to all sites', 'Copy from a site', 'Supplier here', 'Price here', 'Counted here', 'South Street']],
    ['ItemSuppliersTab.jsx', { detail: many, editable: true, homeSiteId: S1 }, ['Company price', '£1.38 a bottle', 'so each site buys what it says.']],
    ['ItemPacksTab.jsx', { detail: many, editable: true, homeSiteId: S1 }, ['Packs are company wide, so every site counts in the same packs.']],
    ['ItemDetailsTab.jsx', { detail: many, editable: true, homeSiteId: S1 }, ['Change them on the Suppliers tab', 'Locked: a site has stock, counts, pars or orders on it.']],
    ['PauseModal.jsx', { items: [listRow], sites: two }, ['At chosen sites', 'Everywhere', 'South Street']],
    ['SetParModal.jsx', { items: [listRow], sites: two }, ['Set par at sites', 'One per site', 'South Street']],
    ['RunOutModal.jsx', { items: [listRow], sites: two }, ['It can no longer be ordered at the checked sites.', 'South Street']],
    ['ChangePricesModal.jsx', { target: { itemIds: ['it-1'] }, sites: two }, ['The company price (every site that follows it)', 'Chosen sites']],
    ['AddItemModal.jsx', { presetSites: [S1] }, ['Already checked from the picker.', 'South Street']],
    ['CategoriesModal.jsx', { orgId: 'org-1', onClose: noop }, ['One list for every site.']],
  ]) {
    const html = await draw(file, props, MANY);
    for (const w of must) assert.ok(html.includes(w), `${file}: "${w}" is missing for many sites`);
  }
});

test('a one site login that cannot change Inventory is told so, and is never sent to head office', { skip: transformSync ? false : 'rolldown is not installed' }, async () => {
  const html = await draw('ThisSiteTab.jsx', { detail: detail(), siteId: S1 }, VIEWER);
  assert.match(html, /Only a login that can change Inventory can change this\./);
  assert.doesNotMatch(html, /Stop ordering, run out<|Order it again|>Bring it back</);
  assert.ok((html.match(/disabled=""/g) || []).length >= 8, 'every box is greyed');
  const listHtml = await draw('CompanyItemList.jsx', { orgCtx: {}, onOpen: noop }, VIEWER);
  assert.doesNotMatch(listHtml, /\+ Add item|\+ Add a local item|>Import</);
  const lock = await draw('../LockLine.jsx', { entity: 'item', id: 'it-1', recordName: 'Whole milk' }, VIEWER);
  assert.match(lock, /Only a login that can change Inventory can change this\./);
  assert.match(lock, /Suggest a change/);
  assert.doesNotMatch(lock, /head office/i);
  assert.match(await draw('../LockLine.jsx', { entity: 'recipe', id: 'r' }, VIEWER), /can change Produce can/);
  assert.match(await draw('../LockLine.jsx', { entity: 'item', id: 'it-1' }, { ...MANY, editorsText: 'Jane Smith' }), /Set by head office\. Ask Jane Smith to change it\./);
});

// ── 3. nothing the older one site screen did is lost ─────────────────────────────────────────────────

test('what the older one site screen did is on the company screens', () => {
  const has = (f, ...words) => { const s = read(ITEMS + f); for (const w of words) assert.ok(s.includes(w), `${f}: ${w}`); };
  // the list: bought or made, the area box, the area of a row with its stock, the red dot, a supplier's code
  has('CompanyItemList.jsx', 'setF(\'how\', e.target.value)', 'setF(\'area\', e.target.value)', 'area_id: next, move_holding: true', 'An area holds this item below zero', 'byCode: itemIdsBySupplierCode', "setF(c.key, !filt[c.key])");
  // Import for one site, worked out by the pop up itself
  has('ImportModal.jsx', '(hideSites || !sc.multi)', 'linkDishes(fileRows, posProducts, { current })', 'leftOutWords(dropped)', 'importKindsFor(');
  // Units, Dimension and Measure, General
  has('UnitsTab.jsx', 'set count', 'set buy', 'Add unit');
  has('DimensionTab.jsx', 'Add bridge');
  has('ItemDetailsTab.jsx', 'label="Accounting group"', 'label="Shelf life (days)"', 'label="SKU"', 'site: { notes: patch.notes }', 'disabled={locked || unitLocked}');
  // Stock: the count, where it sits, the history, par by day with Suggest from the forecast, the order line
  has('ThisSiteTab.jsx', '<StockTab full ', 'move_holding: moveToo', 'oldPlaceWords(siteExtra?.storage_location, areas)', 'is_sellable: e.target.checked', 'counted_here: e.target.checked');
  has('StockTab.jsx', 'setInventoryOnHand(', 'By area', 'Unassigned', 'Movement history', '<OneSiteParByDay ', 'at or below the reorder point: time to order', 'a batch is needed');
  has('OneSiteParByDay.jsx', 'stockApi.parSuggest(locId, item.id)');
  // Suppliers: buy in a named pack, what it works out at, the main one, agreed terms, a new supplier
  has('ItemSuppliersTab.jsx', 'label="You buy it in"', 'Works out at', 'orderFromPack(stockApi, { si, siteId: oneId })', '<AgreedTermsFields ', 'label="Or a new supplier"', 'site: { is_preferred: true }');
  // the recipe of a made item, on the item
  has('ItemRecipeTab.jsx', 'saveRecipeWithLines(', 'Save recipe', 'A batch makes', 'wastagePct: recipe?.wastagePct', 'the cost was NOT worked out again');
  // On hand, Cost and Value under the name; Archive and Restore
  has('ItemPage.jsx', "['On hand'", "['Cost'", "['Value'", 'bringBack(stockApi');
});

// ── 4. the rules ─────────────────────────────────────────────────────────────────────────────────────

const api = (answers = {}) => {
  const calls = [];
  const on = (name) => async (...args) => { calls.push([name, ...args]); const a = answers[name]; return typeof a === 'function' ? a(...args) : a || { data: {}, error: null, queued: [] }; };
  return { calls, ...Object.fromEntries(['saveSupplierItem', 'pauseItems', 'archiveItem', 'setItemSites', 'itemsPage'].map((n) => [n, on(n)])) };
};

test('one price: what the site pays, whether an invoice set it there or it follows the item\'s own', () => {
  const d = detail();
  assert.deepEqual(O.sitePrice(d.supplier_items[0], S1), { price: 8.7, unitPrice: 0.000725, next: { price: 9, from_day: '2027-01-05' } }, 'the price at the site (an invoice moved it)');
  assert.deepEqual(O.sitePrice(d.supplier_items[1], S1), { price: 8.28, unitPrice: 0.00069, next: null }, 'else the pack\'s own');
  const later = { price: 9, from_day: '2027-02-01' };
  const sooner = { price: 8.9, from_day: '2027-01-05' };
  assert.equal(O.sitePrice({ pack_price: 8, next_price: later, sites: [{ location_id: S1, price_here: null, next_price: sooner }] }, S1).next, sooner);
  assert.equal(O.sitePrice({ pack_price: 8, next_price: sooner, sites: [{ location_id: S1, price_here: 8.5 }] }, S1).next, null, 'a company price change does not move a site on its own price');
  assert.equal(O.sitePrice(null, S1).price, null);
  assert.deepEqual(O.typedPrice('8.70', 8.7), { skip: true });
  assert.deepEqual(O.typedPrice('9', 8.7), { price: 9 });
  for (const bad of ['', 'abc', -1]) assert.ok(O.typedPrice(bad, 8.7).error);
});

test('one main supplier: the pack it orders from, set with its cost in one save on the version read', async () => {
  const d = detail({ main_supplier_item_id: 'sp-2' });
  assert.equal(O.usedPackId(d, S1), 'sp-1', 'what the site orders wins');
  d.sites[0].supplier_here = null;
  assert.equal(O.usedPackId(d, S1), 'sp-2', 'else the main one');
  d.supplier_items[1].archived_at = '2026-01-01';
  assert.equal(O.usedPackId(d, S1), null);
  const a = api();
  await O.orderFromPack(a, { si: { id: 'sp-2', row_version: 3 }, siteId: S1 });
  await O.savePrice(a, { si: { id: 'sp-1', row_version: 5 }, siteId: S1, price: 9 });
  assert.deepEqual(a.calls, [
    ['saveSupplierItem', { id: 'sp-2', location_id: S1, site: { is_preferred: true } }, 3, 'inventory'],
    ['saveSupplierItem', { id: 'sp-1', location_id: S1, pack_price: 9 }, 5, 'inventory'],
  ]);
  // the database: with one site the preferred pack is the main supplier, and a price lands where it lives
  const sql = fs.readFileSync(new URL('../../../supabase/migrations/20261025a_OPS_stock_native_2.sql', import.meta.url), 'utf8');
  assert.match(sql, /if v_pref and not \(v_g ->> 'multi'\)::boolean then\s+update stock_co_items x set main_supplier_item_id = v_id/);
  assert.match(sql, /x\.supplier_item_id = v_id and x\.location_id = v_loc and x\.price_here is not null\)\s+or v_loc_cur is distinct from v_cur\) then\s+v_here := true;/);
});

test('pause: the one site is sent without asking; unpausing also clears a pause of the whole company', async () => {
  const a = api();
  await O.pauseOneSite(a, { items: ['it-1'], siteId: S1, until: '2027-01-03' });
  assert.deepEqual(a.calls.map((c) => [c[1].sites, c[1].paused, c[1].until]), [[[S1], true, '2027-01-03']]);
  const b = api();
  await O.pauseOneSite(b, { items: ['it-1'], siteId: S1, paused: false });
  assert.deepEqual(b.calls.map((c) => [c[1].sites, c[1].paused]), [[[S1], false], [null, false]]);
  const c = api();
  await O.pauseOneSite(c, { items: ['it-1'], siteId: S1, paused: false, everywhere: false });
  assert.equal(c.calls.length, 1, 'nothing else to clear');
  const no = api({ pauseItems: { error: new Error('No.') } });
  assert.equal((await O.pauseOneSite(no, { items: ['it-1'], siteId: S1, paused: false })).error.message, 'No.');
  assert.equal(no.calls.length, 1, 'a refusal stops there');
});

test('bring back: off the archive and in use again, or it would archive itself again', async () => {
  const a = api();
  await O.bringBack(a, { id: 'it-1', version: 7, archived: true, on: false, siteId: S1 });
  assert.deepEqual(a.calls, [['archiveItem', 'it-1', 7, false], ['setItemSites', { items: ['it-1'], add: [S1] }]]);
  const b = api();
  await O.bringBack(b, { id: 'it-1', version: 7, archived: true, on: true, siteId: S1 });
  assert.deepEqual(b.calls.map((c) => c[0]), ['archiveItem']);
  const refused = await O.bringBack(api({ setItemSites: { data: { refused: [{ error: 'This item is archived.' }] }, error: null } }), { id: 'x', on: false, siteId: S1 });
  assert.equal(refused.error.message, 'This item is archived.');
});

test('buying in a named pack, and what the price works out at', () => {
  const packs = [{ id: 'p-1', name: 'Bottle', qtyInBase: 2000 }, { id: 'p-2', name: 'Case', qtyInBase: 12000 }];
  assert.deepEqual(O.buyInPack(packs, 'p-2', '2', 'ml'), { pack_qty: '1', inner_qty: '24000', inner_unit: 'ml', pack_description: '2 Case' });
  assert.equal(O.buyInPack(packs, 'p-2', '0', 'ml'), null);
  assert.deepEqual(O.buyPackOf({ pack_qty: 1, inner_qty: 24000, inner_unit: 'ml' }, packs, 'ml'), { id: 'p-2', qty: '2' }, 'it opens as it was typed');
  assert.deepEqual(O.buyPackOf({ pack_qty: 1, inner_qty: 2000, inner_unit: 'ml' }, packs, 'ml'), { id: 'p-1', qty: '1' });
  assert.equal(O.buyPackOf({ pack_qty: 6, inner_qty: 2, inner_unit: 'l' }, packs, 'ml'), null, '6 x 2 l keeps its sizes');
  const d = detail({ purchase_vat_rate: 0.2 });
  const row = { pack_qty: '1', inner_qty: '12000', inner_unit: 'ml', pack_price: '12', price_includes_tax: true };
  const out = O.worksOut(row, d);
  assert.deepEqual([out.base, out.net, out.unit, out.rate], [12000, 10, 10 / 12000, 0.2], 'the VAT comes off');
  assert.equal(O.worksOut(row, d, { us: true }).net, 12, 'a US site: the tax stays in the cost');
  assert.equal(O.worksOut({ ...row, inner_unit: 'kg' }, d).badUnit, true, 'kg into ml needs a bridge');
  assert.equal(O.worksOut({ ...row, pack_price: '' }, d).unit, null);
});

test('the list: bought or made and area, and a search that finds a supplier\'s code and a category', async () => {
  const rows = [['a', 'x1'], ['b', 'x2'], ['c', 'x3']].map(([id, s]) => ({ id, sites: [{ location_id: S1, site_item_id: s }] }));
  const facts = { kinds: { x2: 'MADE', x1: 'PURCHASED', x3: 'PURCHASED' }, areas: { x1: 'fridge' } };
  const ids = (f) => O.siteFilterRows(rows, f, facts, S1).map((r) => r.id);
  assert.deepEqual([ids({ how: 'MADE' }), ids({ how: 'PURCHASED' }), ids({ area: 'fridge' }), ids({ area: 'none' }), ids({ how: 'PURCHASED', area: 'none' }), ids({}), ids(null)],
    [['b'], ['a', 'c'], ['a'], ['b', 'c'], ['c'], ['a', 'b', 'c'], ['a', 'b', 'c']]);
  const a = api({ itemsPage: (q) => ({ data: { rows: q.filters.ids ? [{ id: 'coded' }] : [{ id: 'cat-1' }, { id: 'a' }], next: null }, error: null }) });
  const found = await O.searchMore(a, { orgId: 'o', sites: [S1], q: 'DAI', filters: { on_at: S1 }, cats: [{ id: 'c1', name: 'Dairy' }, { id: 'c2', name: 'Dry' }], byCode: async () => ['coded', 'a'], have: ['a'] });
  assert.deepEqual(found.map((r) => r.id), ['coded', 'cat-1'], 'never a row that is there already');
  assert.deepEqual(a.calls.map((c) => [c[1].search, c[1].filters]), [[null, { on_at: S1, ids: ['coded'] }], [null, { on_at: S1, category_id: 'c1' }]]);
  assert.deepEqual(await O.searchMore(a, { q: 'da', byCode: async () => ['z'] }), [], 'three letters or more');
  assert.deepEqual(await O.searchMore(api({ itemsPage: { error: new Error('x') } }), { q: 'dairy', byCode: async () => { throw new Error('y'); }, cats: [{ id: 'c', name: 'Dairy' }] }), [], 'never an error');
});

test('the words: what a save says, the change log and the export', () => {
  assert.equal(L.addItemSavedWords('Whole milk', 1, { one: true }), 'Whole milk saved. It is on the count sheet and Order pad now.');
  assert.equal(L.queuedWords([{ location_id: S1 }], { one: true }), 'Saved. It catches up within a minute.');
  assert.equal(queuedNote([{ location_id: S1 }], { one: true }), 'It catches up within a minute.');
  assert.equal(queuedNote([], { one: true }), '');
  assert.deepEqual(L.jobsProgress([{ id: 1, status: 'running' }], [1], () => 'North Street', { one: true }).line, 'Still saving');
  assert.equal(L.jobsProgress([{ id: 1, location_id: S1, status: 'failed', last_error: 'Busy.' }], [1], () => 'North Street', { one: true }).failed[0].words, 'It did not finish: Busy.');
  const by = new Map([[S1, { name: 'North Street' }]]);
  const what = (field, after = 1) => changeWords({ field, location_id: S1, after }, by, { one: true, currency: 'GBP' }).what;
  assert.deepEqual(['price_here', 'pack_price', 'current_cost', 'supplier_here', 'counted_here', 'par_level'].map((f) => what(f)), ['Price', 'Price', 'Cost', 'Supplier', 'Tracked', 'Par']);
  assert.equal(what('on_here', true), 'In use again');
  assert.equal(changeWords({ field: 'price_here', location_id: S1, after: 1 }, by, {}).what, 'Price here, North Street', 'many sites: as it was');
  const ex = L.exportRows([listRow], { sites: list, siteName: () => 'North Street' }, { one: true });
  const row = Object.fromEntries(ex.headers.map((c) => [c.label, c.key(ex.rows[0])]));
  assert.deepEqual([row.Price, row.Supplier, row['On hand'], row.Par, row['Reorder at']], [8.7, 'Northern Dairies', 8000, 12000, 10000], 'the price it pays');
  assert.doesNotMatch(Object.keys(row).join(), /site|company|local|here/i);
  assert.equal(O.oldPlaceWords('Back fridge', [{ name: 'Fridge' }]), 'Written before stock areas: Back fridge');
  assert.equal(O.oldPlaceWords('fridge ', [{ name: 'Fridge' }]), '');
  assert.equal(O.priceChangeWords(1, null), '1 price changes from today');
  assert.equal(O.priceChangeWords(5, '3 Nov'), '5 prices change from 3 Nov');
});

test('house rules in the new files', () => {
  for (const f of ['lib/stock/oneSiteItem.js', 'lib/stock/siteItemReads.js', `${ITEMS}ThisSiteTab.jsx`, `${ITEMS}ItemRecipeTab.jsx`]) {
    assert.doesNotMatch(read(f), /[–—]/, `${f}: no em or en dash`);
    assert.doesNotMatch(read(f), /\btill\b/i, `${f}: POS`);
  }
  assert.doesNotMatch(read('lib/stock/siteItemReads.js'), /\.(?:insert|update|upsert|delete|rpc)\(/, 'reads only');
});
