// src/lib/stock/oneSetOfScreens.produce.test.js
//
// 5.12.318 (the owner's rule, 16 Dec 2026): one set of stock screens for every company, one site or many.
// Produce: Recipes, a recipe, Prep and Batches.
//   1. Nothing is hidden from or refused to a one site company unless it needs a second site. Every place that
//      asks "2 or more sites?" is on the list below with its reason: a new one fails here until it is.
//   2. A one site company never reads about sites, head office or a company record.
//   3. What the older one site screen did and the company screens did not is in the company screens: starting
//      from a POS product, what is missing a recipe, the cost and GP as you type, and the warnings.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  recipeTabs, archiveWords, swapWords, optionSiteWords, listColumns, exportRows, subLine, filtersToServer, BLANK_FILTERS,
} from './recipeRules.js';
import { unusableCompanyLine, costNotWorkedOut, sizesDoneWords, sellsAsHint, cloneSites } from './oneSiteRecipeTools.js';
import { liveCosts, costingLines, menuNetPrice, unpricedCount, unitCostWords, NO_PRICE_WORDS, NEW_HERE_WORDS, BAD_UNIT_WORDS } from './recipeLiveCost.js';
import { suggestFreeProduct } from './recipeMatch.js';

const SECTIONS = new URL('../../backoffice/sections/', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, SECTIONS), 'utf8');
/** The lines that run (a comment is not a screen), numbered. */
const code = (f) => read(f).replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, '')).split('\n')
  .map((t, i) => ({ at: `${f}:${i + 1}`, t: t.replace(/(^|\s)\/\/.*$/, '') })).filter((l) => l.t.trim());

// RecipesSite and OneSiteRecipeTools are the older screen: only for a scope that could not be read.
const OLD = new Set(['RecipesSite.jsx', 'OneSiteRecipeTools.jsx']);
const FILES = ['Recipes.jsx', 'Batches.jsx', ...fs.readdirSync(new URL('produce/', SECTIONS)).filter((f) => /\.jsx?$/.test(f) && !OLD.has(f)).map((f) => `produce/${f}`)];

// ── 1. nothing hidden ────────────────────────────────────────────────────────

// [file, what the line holds, why it needs a second site]
const NEEDS_TWO_SITES = [
  ['Batches.jsx', 'if (sc.multi && !sc.oneSite)', 'All sites: the grid of every site; with one site the same list is under How each is made'],
  ['produce/CentralKitchen.jsx', 'if (!sc.multi) return null;', 'a central kitchen makes for other sites'],
  ['produce/PrepPage.jsx', 'siteName && sc.multi', 'the title names the site only when there is more than one'],
  ['produce/RecipeDetailsTab.jsx', "sc.multi && has('menu')", 'Menu product is a product of the Multi site menu'],
  ['produce/RecipeDetailsTab.jsx', 'sc.multi && kitchens.length > 0', 'Kitchen only: made at the central kitchen for other sites'],
  ['produce/RecipeOptionsEditor.jsx', '{sc.multi && (', 'Menu product is a product of the Multi site menu'],
  ['produce/RecipeMissing.jsx', '{sc.multi && <Th>Site</Th>}', 'the Site column'],
  ['produce/RecipeMissing.jsx', '{sc.multi && <Td>{row.site_name', 'the Site column'],
  ['produce/RecipeMissing.jsx', 'fromSiteName: sc.multi && row.suggested', 'names another site the recipe is on'],
  ['produce/SwapIngredientModal.jsx', '{sc.multi && <Th right>Sites</Th>}', 'the count of sites'],
  ['produce/SwapIngredientModal.jsx', '{sc.multi && <Td right num>{x.sites_on', 'the count of sites'],
  ['produce/RecipeIngredientsTab.jsx', "{sc.multi && <div style={{ display: 'flex', gap: 10", 'Cost at: the average, or which site'],
  ['produce/RecipeList.jsx', '{sc.multi && row.local_location_id', 'Local: a recipe of one site and not the others'],
  ['produce/RecipeList.jsx', "FILTER_CHIPS.filter((c) => sc.multi || c.key !== 'local')", 'Local: a recipe of one site and not the others'],
  ['produce/RecipePage.jsx', '{sc.multi && isLocal && <Pill', 'Local: a recipe of one site and not the others'],
  ['produce/RecipePage.jsx', '{sc.multi && isLocal && companyEditor', 'making a local recipe one for every site'],
  ['produce/RecipePage.jsx', '{showLock && sc.multi && (', 'the words only: one site has its own lock line'],
  ['produce/RecipePage.jsx', '{cloneOpen && sc.multi && (', 'the sites the copy starts at: one site has Clone with the POS product'],
  ['produce/RecipePage.jsx', '          {sc.multi && (', 'the sites a new recipe starts at: one site is sent without asking'],
  ['produce/RecipePage.jsx', "{sc.multi && <span style={ui.sub}>Link each site's", 'the words only: one site picks the product on the form'],
];
const ASKS = /\bsc\.multi\s*&&|&& sc\.multi\b|\bsc\.multi \|\| c\.key|if \(!?sc\.multi|if \(!?single\b|!single\s*&&|\bsc\.multi \? [^:?]+ : (null|false|undefined\))/;

test('nothing in Produce is hidden from a one site company unless it needs a second site', () => {
  const used = new Set();
  const found = [];
  for (const f of FILES) {
    for (const l of code(f)) {
      if (!ASKS.test(l.t) || /single\) say\(|single\) return; /.test(l.t)) continue;
      const i = NEEDS_TWO_SITES.findIndex(([file, has]) => file === f && l.t.includes(has));
      if (i < 0) found.push(`${l.at} ${l.t.trim().slice(0, 140)}`); else used.add(i);
    }
  }
  assert.deepEqual(found, [], 'this asks for 2 or more sites: open it to every company, or add it to the list with its reason');
  assert.deepEqual(NEEDS_TWO_SITES.filter((_, i) => !used.has(i)), [], 'a reason on the list no line needs any more');
});

test('the routers never choose a screen by how many sites there are', () => {
  const recipes = read('Recipes.jsx');
  assert.doesNotMatch(code('Recipes.jsx').map((l) => l.t).join('\n'), /multi/);
  assert.match(recipes, /if \(!sc\.company\) return <RecipesSite siteId=\{siteId\} \/>;/);
  assert.match(read('Batches.jsx'), /return <BatchSiteTools siteId=\{id\} orgCtx=\{orgCtx\}><BatchesSiteHow key=\{id\} siteId=\{id\} \/><\/BatchSiteTools>;/, 'one line for every one site view');
  assert.match(read('produce/RecipeSitesTab.jsx'), /return useStockScope\(\)\.multi \? <SitesTable \{\.\.\.props\} \/> : <RecipeThisSite \{\.\.\.props\} \/>;/, 'the Sites tab is there for both');
  assert.deepEqual(recipeTabs(false).map((t) => t.value), recipeTabs(true).map((t) => t.value));
});

// ── 2. the words ─────────────────────────────────────────────────────────────

const SITE_WORDS = /head office|every site|any site|all sites|other sites|each site|per site|company (recipe|stock item|change|record|price)|sites tab|multi site menu|at each\b|sites? (it|they|the copy) starts?|switched on at/i;
// Lines with those words that a one site company never sees, and why.
const MANY_ONLY_FILES = new Set(['CloneRecipeModal.jsx', 'CentralKitchen.jsx', 'KitchenDeliveryNote.jsx', 'KitchenIngredients.jsx', 'KitchenOrdersIn.jsx', 'KitchenPickSend.jsx', 'KitchenPlan.jsx', 'RechargeStatement.jsx', 'RecipeSitesTab.jsx'].map((f) => `produce/${f}`));
const MANY_ONLY_LINES = [
  ['produce/MakeSizesModal.jsx', "const NOTE = 'Each size becomes", 'oneSite reads sizesNoteWords'],
  ['produce/RecipeDetailsTab.jsx', 'const MENU_PRODUCT_NOTE =', 'the Menu product box is for many sites'],
  ['produce/RecipeDetailsTab.jsx', 'placeholder="Search the Multi site menu"', 'the Menu product box is for many sites'],
  ['produce/RecipeDetailsTab.jsx', 'Only the kitchen makes it; other sites buy it', 'Kitchen only is for many sites'],
  ['produce/RecipeDetailsTab.jsx', "'Every site can make this recipe again.'", 'Kitchen only is for many sites'],
  ['produce/RecipeIngredientsTab.jsx', 'See the same recipe costed at any site.', 'the Cost at box is for many sites'],
  ['produce/RecipeList.jsx', 'const HO_HINT =', 'one site reads the standard target'],
  ['produce/RecipeList.jsx', "'Company recipes. Each one says which sites", 'the sub line of All sites'],
  ['produce/RecipeOptionsEditor.jsx', 'label="Menu product (optional)"', 'the Menu product box is for many sites'],
  ['produce/RecipeOptionsEditor.jsx', 'placeholder="Search the Multi site menu"', 'the Menu product box is for many sites'],
  ['produce/RecipePage.jsx', 'a company recipe?`', 'Make it a company recipe is for many sites'],
  ['produce/RecipePage.jsx', 'is now a company recipe.', 'Make it a company recipe is for many sites'],
  ['produce/RecipePage.jsx', 'Company recipe, set by head office.', 'one site has its own lock line'],
];

test('a one site company never reads about sites, head office or a company record', () => {
  const used = new Set();
  const found = [];
  for (const f of FILES.filter((x) => !MANY_ONLY_FILES.has(x))) {
    for (const l of code(f)) {
      if (!SITE_WORDS.test(l.t) || /sc\.multi|\bsingle\b|\bmulti \?/.test(l.t)) continue;   // one line with both words says which is which
      const i = MANY_ONLY_LINES.findIndex(([file, has]) => file === f && l.t.includes(has));
      if (i < 0) found.push(`${l.at} ${l.t.trim().slice(0, 160)}`); else used.add(i);
    }
  }
  assert.deepEqual(found, [], 'words about sites on a line that does not ask how many there are');
  assert.deepEqual(MANY_ONLY_LINES.filter((_, i) => !used.has(i)), [], 'a line on the list that is gone');
  for (const f of ['RecipeThisSite.jsx', 'RecipeFromMenu.jsx', 'RecipeCostStrip.jsx', 'SellsAs.jsx']) {
    const text = read(`produce/${f}`);
    assert.doesNotMatch(text, /[–—]/, `${f}: no long dash`);
    assert.doesNotMatch(code(`produce/${f}`).map((l) => l.t).join('\n'), /['">][^'"<]*\b(till|tick)s?\b/i, `${f}: POS and check`);
  }
});

test('the rule words: what a one site company reads, and the many sites words left as they were', () => {
  assert.equal(archiveWords('Latte', true), 'Archive Latte? It is taken off its POS product. Its history is kept, and you can restore it.');
  assert.match(archiveWords('Latte'), /unlinked at every site/);
  assert.equal(swapWords({ recipes: 2, sites: 1, single: true }), '2 recipes change');
  assert.equal(swapWords({ recipes: 1, single: true }), '1 recipe changes');
  assert.equal(swapWords({ recipes: 2, sites: 5 }), '2 recipes change at 5 sites');
  assert.deepEqual(optionSiteWords(null, 'Northgate', true), { found: false, words: 'Not found on your menu: link it' });
  assert.deepEqual(optionSiteWords({ site_modifier_id: 'x' }, 'Northgate', true), { found: true, words: 'Found on your menu' });
  assert.equal(optionSiteWords(null, 'Northgate').words, 'Not found at Northgate: link it');
  assert.deepEqual(listColumns({ oneSite: 'a', single: true }).map((c) => c.label), ['Name', 'Type', 'Sold as', 'Cost', 'Price', 'GP %', 'Target', 'Allergens']);
  assert.ok(listColumns({ oneSite: 'a' }).some((c) => c.label === 'Cost here'), 'one picked site of many: as before');
  assert.equal(subLine({ kind: 'prep' }, [], true), 'Prep', 'a sauce nobody sells is not "Not linked yet"');
  assert.match(subLine({ kind: 'dish' }, [], true), /Not linked yet/);
  const csv = exportRows([{ name: 'Latte', kind: 'dish', cost_avg: 0.5, price_low: 3, price_high: 3, gp_low: 80, gp_high: 80 }], { sites: [{ id: 'a' }], single: true });
  assert.deepEqual(csv.headers.map((h) => h.label), ['Name', 'Kind', 'Type', 'Sold as', 'Cost', 'Price', 'GP %', 'Target GP %', 'Below target', 'Allergens']);
  for (const w of [sizesDoneWords(2, 'dish'), sizesDoneWords(1, 'prep'), sellsAsHint(0), sellsAsHint(3)]) assert.doesNotMatch(w, SITE_WORDS);
});

// ── 3. what the older screen did ─────────────────────────────────────────────

test('from a POS product: one press opens a recipe with the name typed and the product linked by itself', () => {
  const menu = read('produce/RecipeFromMenu.jsx');
  assert.match(menu, /onOpen\('new', \{ tab: 'details', siteId: site\.siteId, start: \{ menuItem: \{ id: p\.id, name: p\.name \} \} \}\)/);
  assert.match(menu, /No recipe yet \(\$\{site\.free\.length\}\)/, 'what has no recipe is one press away, counted');
  assert.match(menu, /Recipes with no POS product yet/, 'a copy or a size waits where its words say');
  const list = read('produce/RecipeList.jsx');
  assert.match(list, /kept\?\.tab \|\| \(single \? 'dishes' : 'all'\)/, 'a one site company opens on its POS products');
  assert.match(list, /const oneSiteTabs = oneId \? \[\{ id: 'dishes', label: 'Dishes' \}, \{ id: 'prep', label: 'Prep' \}\] : \[\];/, 'one picked site of many has them too');
  const page = read('produce/RecipePage.jsx');
  assert.match(page, /name: start\?\.menuItem\?\.name \|\| ''/);
  assert.match(page, /useState\(start\?\.menuItem \|\| null\)/);
  assert.match(page, /const at = single \? cloneSites\(here, menuId\) : sitesArg\(ticked\)\.map\(\(s\) => \(menuId && s\.location_id === here \? \{ \.\.\.s, menu_item_id: menuId \} : s\)\);/, 'one save makes the recipe and the link');
  assert.deepEqual(cloneSites('loc', 'm1'), [{ location_id: 'loc', on: true, menu_item_id: 'm1' }]);
  assert.match(page, /Save and go back to the list/);
  assert.match(read('produce/RecipeMissing.jsx'), />Make a recipe<\/Btn>/, 'a product that sold with no recipe starts one too');
  // the list comes back as it was left
  assert.match(read('Recipes.jsx'), /kept=\{kept\} onKeep=\{setKept\}/);
});

test('This site: the POS product, how it is made, what is held and what it sold', () => {
  const t = read('produce/RecipeThisSite.jsx');
  for (const w of ['Sold as (POS product)', 'How it is made', 'In stock now', 'Sold, last 7 days', 'Sale price', 'Target GP', 'Use this recipe']) assert.ok(t.includes(w), w);
  assert.match(t, /stockApi\.setRecipeSites\(recipe\.id, \[\{ location_id: siteId, menu_item_id: p\.id \}\], version, 'produce'\)/);
  assert.match(t, /stockApi\.batchSetHow\(recipe\.id, siteId, how, version\)/);
  assert.doesNotMatch(t, /TableWrap/, 'a form, so nothing scrolls sideways');
});

test('a one site company finds every recipe: one not in use, and an archived one', () => {
  const list = read('produce/RecipeList.jsx');
  assert.match(list, /filtersToServer\(filt, wholeCompany \? null : oneId\)/);
  assert.match(list, /wholeCompany \? null : pageSites\(/);
  assert.equal(filtersToServer({ ...BLANK_FILTERS }, null), null, 'no on_at, which would leave out a recipe that is off');
  assert.deepEqual(filtersToServer({ ...BLANK_FILTERS, archived: true }, null), { archived: true });
});

test('nothing typed is lost: details, ingredients and steps ask before they are left, and copies wait for a save', () => {
  const page = read('produce/RecipePage.jsx');
  assert.match(page, /onChange=\{openTab\}/);
  assert.match(page, /if \(t === tab \|\| !\(await leaveForm\(\)\)\) return;/);
  assert.match(page, /const leave = async \(\) => \{\n {4}if \(!\(await leaveForm\(\)\)\) return;/);
  assert.match(page, /disabled=\{busy \|\| unsaved\}/, 'Clone copies what is saved');
  assert.match(read('produce/RecipeIngredientsTab.jsx'), /disabled=\{saving \|\| stepsWait \|\| dirty \|\| !savedLines\.length\}/, 'so does Make sizes');
  for (const f of ['RecipeDetailsTab', 'RecipeIngredientsTab']) assert.match(read(`produce/${f}.jsx`), /useEffect\(\(\) => \{ onDirty\?\.\(dirty[^)]*\); return \(\) => onDirty\?\.\(false\); \}/);
});

test('the older screen\'s warnings are in the company screens', () => {
  assert.deepEqual(unusableCompanyLine([{ name: 'Milk', qty: 1, usable_pct: 100 }, { name: 'Onion', qty: 2, usable_pct: 0 }]), { name: 'Onion', error: 'Usable % is a number above 0, up to 100.' });
  assert.equal(unusableCompanyLine([{ name: 'Milk', qty: 1, usable_pct: '' }]), null);
  assert.match(costNotWorkedOut({ cost: { ok: false } }), /not worked out again/);
  assert.equal(costNotWorkedOut({ cost: { ok: true } }), '');
  assert.equal(costNotWorkedOut({ cost: null }), '', 'a dish makes no item');
  const details = read('produce/RecipeDetailsTab.jsx');
  assert.match(details, /madeItemSharedWords\(/, 'another recipe makes the same item');
  assert.match(details, /yieldUnitForMade\(d\.yield_unit, it\.base_unit\)/, 'a 10 l batch stays 10 l');
  assert.match(read('produce/RecipeIngredientsTab.jsx'), /<RecipeFactsLine /, 'the allergens and Checked, under the ingredients');
  assert.match(read('produce/RecipeList.jsx'), /joinBeforeSwap\(stockApi, site\.recipes/, 'Swap never skips a recipe without saying so');
});

// the live cost: company items and packs on the site's own costs
const CTX = () => ({
  itemsById: {
    s1: { id: 's1', kind: 'PURCHASED', baseUnit: 'ml', currentCost: 0.001, itemConversions: [], formats: [] },
    s2: { id: 's2', kind: 'PURCHASED', baseUnit: 'g', currentCost: 0.02, itemConversions: [], formats: [] },
    s3: { id: 's3', kind: 'PURCHASED', baseUnit: 'each', currentCost: 0.05, itemConversions: [], formats: [] },
    s5: { id: 's5', kind: 'PURCHASED', baseUnit: 'g', currentCost: null, itemConversions: [], formats: [] },
  },
  recipesByOutputItem: {},
});
const AT = { c1: 's1', c2: 's2', c3: 's3', c5: 's5' };
const siteItemOf = (id) => AT[id] || null;
const LINES = [
  { key: 'a', component_item_id: 'c1', name: 'Milk', base_unit: 'ml', qty: 200, unit: 'ml', usable_pct: 100 },
  { key: 'b', component_item_id: 'c2', name: 'Espresso', base_unit: 'g', qty: 18, unit: 'g', usable_pct: 100 },
  { key: 'c', component_item_id: 'c3', name: 'Cup', base_unit: 'each', qty: 1, unit: 'each', usable_pct: 100, order_types: ['takeaway'] },
];
const near = (a, b, words) => assert.ok(Math.abs(a - b) < 1e-9, `${words || ''} ${a} is ${b}`);

test('the cost and GP as you type: the plate, each order type, and the cost beside each line', () => {
  const r = liveCosts({ recipe: { kind: 'dish', yield_qty: '1', yield_unit: 'each' }, lines: LINES, ctx: CTX(), siteItemOf, netPrice: 2, target: 72, live: true });
  near(r.plate, 0.56, 'eat in leaves out the cup');
  near(r.gpPct, 72);
  near(r.foodPct, 28);
  near(r.byType.takeaway.cost, 0.61);
  assert.equal(r.byType.takeaway.below, true);
  assert.equal(r.byType['dine-in'].below, false);
  near(r.lines.a.cost, 0.2);
  assert.equal(r.lines.a.unitWords, unitCostWords(0.001, 'ml'));
  assert.deepEqual(r.left, []);
  near(liveCosts({ recipe: { kind: 'dish' }, lines: LINES, view: 'takeaway', ctx: CTX(), siteItemOf, live: true }).plate, 0.61, 'the view picked');
  // portions: a sale takes 1 of them, once the database divides it
  const four = { kind: 'dish', yield_qty: '4', yield_unit: 'each' };
  near(liveCosts({ recipe: four, lines: LINES, ctx: CTX(), siteItemOf, live: false }).plate, 0.56, 'before the update a sale takes it all');
});

test('a line that cannot be costed says why and is named, never a lower cost in silence', () => {
  const lines = [...LINES, { key: 'd', component_item_id: 'c5', name: 'Sugar', base_unit: 'g', qty: 5, unit: 'g' }, { key: 'e', component_item_id: 'new', name: 'Syrup', base_unit: 'ml', qty: 5, unit: 'ml' }, { key: 'f', component_item_id: 'c1', name: 'More milk', base_unit: 'ml', qty: 1, unit: 'kg' }];
  const r = liveCosts({ recipe: { kind: 'dish' }, lines, ctx: CTX(), siteItemOf, netPrice: 2, live: true });
  assert.deepEqual(r.left, ['Sugar', 'Syrup', 'More milk']);
  assert.equal(r.lines.d.words, NO_PRICE_WORDS);
  assert.equal(r.lines.e.words, NEW_HERE_WORDS);
  assert.equal(r.lines.f.words, BAD_UNIT_WORDS);
  near(r.plate, 0.56);
  const none = liveCosts({ recipe: { kind: 'dish' }, lines: [], ctx: CTX(), siteItemOf, netPrice: 2, live: true });
  assert.equal(none.plate, null, 'an empty recipe is not a plate of 0.00');
  assert.equal(none.gpPct, null, 'nor a GP of 100%');
  assert.equal(unpricedCount({ lines: [{ componentItemId: 's5' }, { componentItemId: 's1' }] }, CTX()), 1);
});

test('a pack counts its size, a batch costs 1 of what it makes, and a blank amount never breaks it', () => {
  const bottle = { key: 'p', component_item_id: 'c1', name: 'Milk', base_unit: 'ml', qty: 2, unit: '@pk', packs: [{ id: 'pk', name: 'Bottle', qty_in_base: 2000 }] };
  assert.deepEqual(costingLines([bottle], siteItemOf).map((l) => [l.componentItemId, l.qty, l.unit]), [['s1', 4000, 'ml']]);
  const r = liveCosts({ recipe: { kind: 'prep', yield_qty: '10', yield_unit: 'l' }, lines: [bottle], ctx: CTX(), siteItemOf, live: true });
  near(r.total, 4);
  near(r.perYield, 0.4, 'per l');
  assert.deepEqual(r.byType, {}, 'a prep has no order types');
  assert.equal(liveCosts({ recipe: { kind: 'prep', yield_qty: '1', yield_unit: 'l' }, lines: [{ ...bottle, packs: [] }], ctx: CTX(), siteItemOf, live: true }).lines.p.words, BAD_UNIT_WORDS, 'a pack that is gone');
  assert.equal(liveCosts({ recipe: { kind: 'dish' }, lines: [{ ...LINES[0], qty: '' }], ctx: CTX(), siteItemOf, live: true }).error, null);
});

test('GP is on the price with its tax out, and a size takes its parent\'s tax', () => {
  const rates = [{ id: 't', rate: 0.2, type: 'inclusive', active: true }];
  const byId = { p: { id: 'p', taxRateId: 't' } };
  near(menuNetPrice({ id: 'x', price: 6, taxRateId: 't' }, byId, rates), 5);
  near(menuNetPrice({ id: 'y', price: 6, parentId: 'p' }, byId, rates), 5);
  near(menuNetPrice({ id: 'z', pricing: { base: 6 } }, byId, []), 6, 'no tax set up');
  assert.equal(menuNetPrice(null), null);
  assert.equal(menuNetPrice({ id: 'q' }), null, 'no price, no GP');
});

test('the product offered first is the free one with the recipe\'s own name', () => {
  const free = [{ id: 'a', name: 'Flat white' }, { id: 'b', name: 'Latte' }];
  assert.equal(suggestFreeProduct({ name: ' latte ' }, free), 'b');
  assert.equal(suggestFreeProduct({ name: 'Mocha' }, free), null);
  assert.equal(suggestFreeProduct(null, free), null);
  assert.match(read('produce/SellsAs.jsx'), /site\.ready && site\.fresh && !site\.error/, 'never from a list that may be old');
});
