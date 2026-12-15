// src/lib/stock/importMappers.js
//
// MULTI SITE STOCK, Drop 1 (migration 20261024a): reading an import file into the rows the database
// stages (stock_import_stage). Map 4.3 and 8.2 step 11, design 2.4 and A18, contract 3.5.
//
//   A ServOS CSV, or an export from Nory or MarketMan, becomes rows of five kinds: items, suppliers,
//   supplier items (a supplier's pack and price of an item), pars and, from Drop 2 (migration
//   20261025a, contract 3.4), recipes: one ingredient a line in the file, grouped here into one
//   staged row per recipe with its lines, kind, yield, made item, sites and till product.
//   5.12.100 (migration 20261208a): a sixth kind, unit bridges: "this much of one unit of an item equals
//   that much of another" (30 oz = 40 fl oz), one bridge a line: Item, This much, Unit, Equals, Equal unit.
//   5.12.200 (migration 20261230a): a recipe's POS item (till_product: the product's name, or its id at
//   a site) is now linked by the database on import, at each site of the row that has that product.
//   14 Dec 2026 (oneSite, a ONE SITE company's Import): mapFile and stageFile take the company's one
//   site. Every row is staged for it whatever site name the file carries (sites null: the job's one
//   site), a par and a price name it by its ServOS name (a par needs no Site column), and the names that
//   differ are handed back (otherSites) for one plain line. Review fix (same day): a par or price row that
//   names the venue wins over another site's row for the same item, an item with no row for the venue
//   takes the first site's rows, and stageFile's siteRows says which. A many sites company reads exactly
//   as before.
//   20270128b: a supplier price row may carry Agreed until (a date, read the venue's way and sent as
//   YYYY-MM-DD) and Allowed difference % (0 to 100), the pack sheet's two boxes for a supplier with
//   agreed prices. The database refuses them for any other supplier, in words on the check screen.
//   Nothing here writes or decides: the database checks every staged row (new, change, same, skip
//   or problem) and the check screen shows its answer. These rules only read the file, match its
//   headings to our fields, turn text into values ('1.38', '6 x 1L', 'Mon-Fri', '2pm') and say in
//   plain words which values could not be read.
//
// Headings are matched case blind, ignoring spaces and punctuation ('UOMName', 'UOM name' and
// 'uom_name' are one heading). Each source has its own heading list (ALIASES): the first heading a
// field's list finds wins, so a 'Supplier' column is the supplier even when there is a 'Name'
// column too. Any heading no field uses is listed on the check screen ('These columns were not
// used'). The Nory and MarketMan lists start from their help pages and API names (decision 13):
// real export files from a group switching over should be tried before its go live.
//
// Pure: no I/O. Parts lifted from Phase 1 (origin/feat/stock-company src/lib/stock/company/
// stockCompanyRules.js: parseCsv, CSV_COLUMNS, the aliases, csvRowsFor, chunk, ratePercent,
// parseRatePercent). Unit tested in importMappers.test.js with small made up files.

import { normDay } from './purchasingRules.js';
import { normaliseAllergenId, isUkAllergen } from '../kioskAllergens.js';
import { globalFactor, isKnownUnit, normUnit } from './units.js';
import { recipePortions } from './costing.js';
import { portionsRuleLive } from './portionsRule.js';
import { isUsSite, stockTaxWords } from './stockRegion.js';

// -- reading the file --------------------------------------------------------------------------

// The separator a file uses: the one seen most often in its first line, outside quotes.
function sniffDelimiter(s) {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '"') q = !q;
    else if (!q && (ch === '\n' || ch === '\r')) break;
    else if (!q && ch in counts) counts[ch]++;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ',';
}

/**
 * Read CSV text into rows of strings: quotes, doubled quotes, line breaks inside quotes, CR LF, a
 * leading byte order mark, and files saved with ';' or tabs between the values. Empty lines are
 * left out. Lifted from Phase 1 (commas only there).
 */
export function parseCsv(text, { delimiter = null } = {}) {
  const out = [];
  let row = [];
  let cell = '';
  let q = false;
  const s = String(text || '').replace(/^\uFEFF/, '');
  const sep = delimiter || sniffDelimiter(s);
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else q = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') { q = true; continue; }
    if (ch === sep) { row.push(cell); cell = ''; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) out.push(row);
      row = [];
      continue;
    }
    cell += ch;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) out.push(row);
  return out;
}

/** A list in pieces of `size` (the stage call takes 2,000 rows at most). */
export function chunk(list, size = 2000) {
  const out = [];
  const n = Math.max(1, Math.trunc(Number(size)) || 2000);
  for (let i = 0; i < (list || []).length; i += n) out.push(list.slice(i, i + n));
  return out;
}

/** VAT as a percent for people: 0.2 -> "20%", 0.125 -> "12.5%", null -> "". (Phase 1) */
export function ratePercent(rate) {
  if (rate == null || rate === '' || !Number.isFinite(Number(rate))) return '';
  return `${Number((Number(rate) * 100).toFixed(3))}%`;
}

/** A typed percent to a rate: "20" -> 0.2, "" -> null, junk -> NaN. (Phase 1) */
export function parseRatePercent(text) {
  const t = String(text ?? '').replace('%', '').trim();
  if (t === '') return null;
  const v = Number(t);
  if (!Number.isFinite(v) || v < 0 || v >= 100) return Number.NaN;
  return Math.round(v * 10000) / 1000000;
}

// -- the fields of each kind ----------------------------------------------------------------------

/**
 * What each kind of file can carry (our field names). `required`: the file is refused for that kind
 * without them. `oneOf`: at least one of these too.
 * 'site' on items and suppliers is a location column (rows per site): the sites it names are where
 * the item is stocked, or where the supplier can deliver. A recipe file has one ingredient a line:
 * name, ingredient, an amount (qty, or qty per portion) and unit are needed; kind (dish, batch, prep), type (food, drink, meal deal),
 * yield, made item, sites and till product ride on any line of the recipe (the first value wins).
 */
export const CSV_COLUMNS = Object.freeze({
  items: Object.freeze({ required: ['name'], fields: ['name', 'category', 'base_unit', 'type', 'sku', 'barcode', 'purchase_vat', 'allergens', 'shelf_life_days', 'count_pack', 'count_pack_size', 'sites', 'site'] }),
  suppliers: Object.freeze({ required: ['name'], fields: ['name', 'email', 'phone', 'contact_name', 'payment_terms_days', 'account_number', 'min_order_value', 'delivery_days', 'cutoff_time', 'sites', 'site'] }),
  supplier_items: Object.freeze({ required: ['supplier', 'item'], oneOf: ['pack_price', 'price_with_vat'], fields: ['supplier', 'item', 'item_sku', 'supplier_sku', 'supplier_product_name', 'pack_description', 'pack_size', 'pack_qty', 'inner_qty', 'inner_unit', 'base_unit', 'pack_price', 'price_with_vat', 'currency', 'purchase_vat', 'includes_vat', 'site', 'sites', 'agreed_until', 'allowed_diff_pct'] }),
  pars: Object.freeze({ required: ['item', 'site'], oneOf: ['par_level', 'reorder_point', 'min_level'], fields: ['item', 'item_sku', 'site', 'par_level', 'reorder_point', 'min_level'] }),
  // 5.12.304: the amount of a line is Qty (for the whole recipe) or Qty per portion (for 1 portion: saved
  // times the portions the recipe makes, see recipeLine)
  recipes: Object.freeze({ required: ['name', 'ingredient', 'unit'], oneOf: ['qty', 'qty_per_portion'], fields: ['name', 'kind', 'type', 'ingredient', 'item_sku', 'qty', 'qty_per_portion', 'unit', 'usable_pct', 'order_types', 'yield_qty', 'yield_unit', 'made_item', 'sites', 'till_product', 'how'] }),
  // 5.12.100: a unit bridge of an item: this much of one unit = that much of another (weight, volume or count)
  bridges: Object.freeze({ required: ['from_qty', 'from_unit', 'to_qty', 'to_unit'], oneOf: ['item', 'item_sku'], fields: ['item', 'item_sku', 'from_qty', 'from_unit', 'to_qty', 'to_unit'] }),
});

export const IMPORT_KINDS = Object.freeze(['items', 'suppliers', 'supplier_items', 'pars', 'recipes', 'bridges']);

/** The staged row kind of each file kind (stock_co_import_rows.kind). */
export const STAGE_KIND = Object.freeze({ items: 'item', suppliers: 'supplier', supplier_items: 'supplier_item', pars: 'par', recipes: 'recipe', bridges: 'bridge' });
const FILE_KIND = Object.freeze({ item: 'items', supplier: 'suppliers', supplier_item: 'supplier_items', par: 'pars', recipe: 'recipes', bridge: 'bridges' });
const fileKind = (k) => (CSV_COLUMNS[k] ? k : FILE_KIND[k] || null);

/** Our field names in plain words, for 'These columns are missing: Name, Price.' */
export const FIELD_WORDS = Object.freeze({
  name: 'Name', category: 'Category', base_unit: 'Base unit', type: 'Type', sku: 'SKU', barcode: 'Barcode',
  purchase_vat: 'Purchase VAT', allergens: 'Allergens', shelf_life_days: 'Shelf life', count_pack: 'Pack people count in',
  count_pack_size: 'Pack size', sites: 'Sites', site: 'Site', email: 'Order email', phone: 'Phone', contact_name: 'Contact',
  payment_terms_days: 'Payment terms (days)', account_number: 'Account number/name', min_order_value: 'Minimum order',
  delivery_days: 'Delivery days', cutoff_time: 'Order by time', supplier: 'Supplier', item: 'Item', item_sku: 'Item SKU',
  supplier_sku: 'Supplier SKU', supplier_product_name: 'Their name', pack_description: 'Pack', pack_size: 'Pack size',
  pack_qty: 'Packs per case', inner_qty: 'Each pack holds', inner_unit: 'Unit of the pack', pack_price: 'Price',
  price_with_vat: 'Price with VAT', currency: 'Currency', includes_vat: 'Price includes VAT', par_level: 'Par',
  reorder_point: 'Reorder at', min_level: 'Min',
  kind: 'Kind', ingredient: 'Ingredient', qty: 'Amount', qty_per_portion: 'Amount per portion', unit: 'Unit', usable_pct: 'Usable %', order_types: 'Order types',
  yield_qty: 'Yield', yield_unit: 'Yield unit', made_item: 'Made item', till_product: 'POS product',
  how: 'How',
  agreed_until: 'Agreed until', allowed_diff_pct: 'Allowed difference %',
  from_qty: 'This much', from_unit: 'Unit', to_qty: 'Equals', to_unit: 'Equal unit',
});

/**
 * 5.12.57: the field words of a site: a UK site reads FIELD_WORDS exactly; a US site reads 'tax'
 * for VAT and 'POS item' for Till product.
 */
export function fieldWordsFor(currency = null) {
  if (!isUsSite(currency)) return FIELD_WORDS;
  return Object.freeze({
    ...FIELD_WORDS, purchase_vat: 'Purchase tax', price_with_vat: 'Price with tax', includes_vat: 'Price includes tax', till_product: 'POS item',
  });
}

/** 'These columns are missing: Supplier, Price.' ('' when none). oneOf groups read 'Par or Reorder at or Min'. */
export function missingWords(missing, currency = null) {
  const words = fieldWordsFor(currency);
  const list = (missing || []).map((m) => (Array.isArray(m) ? m.map((x) => words[x] || x).join(' or ') : words[m] || m));
  return list.length ? `These columns are missing: ${list.join(', ')}.` : '';
}

/** 'These columns were not used: Storage area, BOM price.' ('' when none). */
export function unusedWords(unknown) {
  const list = (unknown || []).filter(Boolean);
  return list.length ? `These columns were not used: ${list.join(', ')}.` : '';
}

// -- headings each source uses (first match wins) ---------------------------------------------

// 20270128b: the agreed price terms of a supplier pack, in the pack sheet's words. Every source reads
// them the same way: no system exports them, so they are columns a person adds to the file. Only
// headings that can mean nothing else: a file's own 'Tolerance' or 'Agreed to' column may be about
// something else, and read as these it would stop a price list for a normal supplier importing at all
// (the database refuses the terms for a supplier that accepts price changes). Such a column is listed
// as not used, as it always was.
export const AGREED_ALIASES = Object.freeze({
  agreed_until: Object.freeze(['agreed until', 'agreed price until', 'price agreed until']),
  allowed_diff_pct: Object.freeze(['allowed difference %', 'allowed difference', 'allowed diff %', 'allowed diff']),
});

const CSV_ALIASES = {
  items: {
    name: ['name', 'item name', 'stock item', 'item', 'product name', 'product'],
    category: ['category', 'category name', 'group'],
    base_unit: ['base unit', 'unit', 'unit of measure', 'uom'],
    type: ['type', 'item type'],
    sku: ['sku', 'our sku', 'item sku', 'item code', 'code'],
    barcode: ['barcode', 'ean', 'gtin', 'upc'],
    purchase_vat: ['purchase vat', 'vat', 'vat %', 'vat rate', 'tax rate'],
    allergens: ['allergens', 'allergen'],
    shelf_life_days: ['shelf life days', 'shelf life (days)', 'shelf life'],
    count_pack: ['count pack', 'pack people count in', 'pack people use', 'count in'],
    count_pack_size: ['count pack size', 'count pack holds', 'qty in base'],
    sites: ['sites', 'at sites'],
    site: ['site', 'location'],
  },
  suppliers: {
    name: ['supplier name', 'supplier', 'name'],
    email: ['order email', 'email', 'email address', 'e-mail'],
    phone: ['phone', 'telephone', 'phone number', 'tel'],
    contact_name: ['contact name', 'contact'],
    payment_terms_days: ['payment terms (days)', 'payment terms days', 'payment terms', 'terms'],
    account_number: ['account number/name', 'account number', 'account no', 'account #', 'account name', 'account'],
    min_order_value: ['minimum order', 'min order', 'minimum order value', 'min order value'],
    delivery_days: ['delivery days', 'delivers on', 'deliveries'],
    cutoff_time: ['order by time', 'order by', 'cut off time', 'cut off', 'cutoff'],
    sites: ['sites', 'can order', 'can order at'],
    site: ['site', 'location'],
  },
  supplier_items: {
    supplier: ['supplier', 'supplier name', 'vendor'],
    item: ['item', 'item name', 'stock item'],
    item_sku: ['item sku', 'our sku', 'item code'],
    supplier_sku: ['supplier sku', 'sku', 'supplier code', 'product code', 'their code'],
    supplier_product_name: ['their name', 'supplier product name', 'supplier item name', 'product name'],
    pack_description: ['pack description', 'pack'],
    pack_size: ['pack size', 'size'],
    pack_qty: ['packs per case', 'pack qty', 'packs'],
    inner_qty: ['each pack holds', 'inner qty', 'qty per pack'],
    inner_unit: ['unit of the pack', 'inner unit', 'pack unit'],
    base_unit: ['base unit', 'unit'],
    pack_price: ['price', 'pack price', 'case price', 'cost'],
    price_with_vat: ['price with vat', 'price inc vat'],
    currency: ['currency'],
    purchase_vat: ['purchase vat', 'vat', 'vat %', 'vat rate'],
    includes_vat: ['price includes vat', 'includes vat', 'inc vat'],
    site: ['site', 'location', 'at site'],
    sites: ['sites'],
    ...AGREED_ALIASES,
  },
  pars: {
    item: ['item', 'item name', 'stock item', 'name'],
    item_sku: ['item sku', 'sku', 'item code'],
    site: ['site', 'location', 'site name'],
    par_level: ['par', 'par level'],
    reorder_point: ['reorder at', 'reorder point', 'reorder level', 'reorder'],
    min_level: ['min', 'minimum', 'min level', 'min on hand'],
  },
  recipes: {
    name: ['recipe name', 'recipe', 'name', 'dish'],
    kind: ['kind', 'recipe kind', 'recipe type'],
    type: ['type', 'food or drink', 'food type'],
    ingredient: ['ingredient', 'ingredient name', 'item', 'stock item', 'component'],
    item_sku: ['item sku', 'ingredient sku', 'sku', 'item code'],
    qty: ['qty', 'quantity', 'amount'],
    // 5.12.304: an amount for 1 portion is not the line's amount when the recipe makes more than 1 (a sale
    // takes each line over the portions), so it has a field of its own
    qty_per_portion: ['qty per portion', 'quantity per portion', 'amount per portion', 'qty per serving', 'quantity per serving'],
    unit: ['unit', 'uom', 'unit of measure', 'measure'],
    usable_pct: ['usable %', 'usable pct', 'usable percent', 'usable'],
    order_types: ['order types', 'order type', 'applies to', 'channels'],
    yield_qty: ['yield', 'yield qty', 'portions', 'makes', 'batch size'],
    yield_unit: ['yield unit', 'portion unit', 'batch unit'],
    made_item: ['made item', 'output item', 'makes item', 'produces'],
    sites: ['sites', 'at sites', 'locations'],
    till_product: ['pos product', 'till product', 'menu item', 'pos item', 'sold as', 'product'],
    how: ['how', 'how made', 'how it is made', 'made how', 'supply mode'],
  },
  // 5.12.100: 'Item, This much, Unit, Equals, Equal unit' (30, oz, 40, fl oz): the two units of one line
  bridges: {
    item: ['item', 'item name', 'stock item', 'name'],
    item_sku: ['item sku', 'sku', 'item code'],
    from_qty: ['this much', 'from qty', 'from amount', 'from quantity', 'from'],
    from_unit: ['unit', 'from unit', 'of unit'],
    to_qty: ['equals', 'equals this much', 'to qty', 'to amount', 'to quantity', 'to'],
    to_unit: ['equal unit', 'equals unit', 'to unit', 'of equal unit'],
  },
};

// Nory: no self serve stock export (its help page "What can I export from Nory and where?"); its
// Support sends a file with the item screen's words: Name, Category, Type, Supplier, Supplier code,
// Pack size, Price, Storage area, Unit, Location.
const NORY_ALIASES = {
  items: {
    name: ['item name', 'name', 'item', 'inventory item'],
    category: ['category'],
    base_unit: ['unit', 'unit of measure', 'base unit', 'count unit', 'uom'],
    type: ['type', 'item type'],
    sku: ['sku', 'item code'],
    barcode: ['barcode'],
    purchase_vat: ['vat', 'vat rate', 'tax rate', 'tax'],
    allergens: ['allergens'],
    shelf_life_days: ['shelf life', 'shelf life days'],
    sites: ['locations', 'sites'],
    site: ['location', 'site'],
  },
  suppliers: {
    name: ['supplier', 'supplier name'],
    email: ['supplier email', 'order email', 'email'],
    phone: ['supplier phone', 'phone'],
    contact_name: ['supplier contact', 'contact'],
    payment_terms_days: ['payment terms'],
    account_number: ['account number', 'customer number', 'account'],
    min_order_value: ['minimum order value', 'minimum order', 'min order value'],
    delivery_days: ['delivery days'],
    cutoff_time: ['cut-off time', 'cut off time', 'cut off', 'order cut off'],
    site: ['location', 'site'],
  },
  supplier_items: {
    supplier: ['supplier', 'supplier name'],
    item: ['item name', 'name', 'item'],
    item_sku: ['sku', 'item code'],
    supplier_sku: ['supplier code', 'code'],
    supplier_product_name: ['supplier item name', 'invoice name'],
    pack_size: ['pack size', 'pack'],
    base_unit: ['unit', 'unit of measure', 'count unit'],
    pack_price: ['price', 'pack price', 'price per pack', 'cost'],
    purchase_vat: ['vat', 'vat rate', 'tax'],
    site: ['location', 'site'],
    ...AGREED_ALIASES,
  },
  pars: {
    item: ['item name', 'name', 'item'],
    item_sku: ['sku', 'item code'],
    site: ['location', 'site'],
    par_level: ['par level', 'par'],
    reorder_point: ['reorder level', 'reorder point'],
    min_level: ['minimum stock', 'min'],
  },
  // Nory recipe exports: Recipe name, Ingredient, Quantity, UOM, Portions (its help page's words).
  recipes: {
    name: ['recipe name', 'recipe', 'name'],
    kind: ['recipe type', 'type', 'kind'],
    type: ['food or drink', 'food type', 'category'],
    ingredient: ['ingredient', 'ingredient name', 'item name', 'item'],
    item_sku: ['item code', 'sku'],
    qty: ['quantity', 'qty', 'amount'],
    unit: ['uom', 'unit', 'unit of measure'],
    usable_pct: ['usable %', 'yield %', 'usable'],
    order_types: ['channels', 'order types'],
    yield_qty: ['portions', 'yield', 'servings', 'batch size'],
    yield_unit: ['portion unit', 'yield unit', 'batch unit'],
    made_item: ['output item', 'produces', 'made item'],
    sites: ['locations', 'sites'],
    till_product: ['menu item', 'pos item', 'sold as'],
    how: ['how', 'how made', 'how it is made', 'made how', 'supply mode'],
  },
};

// MarketMan: the names of its inventory item export and API (GetInventoryItems: Name, CategoryName,
// UOMName, ParLevel, MinOnHand, StorageNames; PurchaseItems: VendorName, ProductCode, PackQty,
// PacksPerCase, UOMName, Price, PriceWithVat, TaxValue, ScanBarcode). A chain export carries the
// buyer (site) on each row. PackQty is what one pack holds, PacksPerCase the packs in a case.
const MARKETMAN_ALIASES = {
  items: {
    name: ['item name', 'inventory item name', 'inventory item', 'name'],
    category: ['category name', 'category'],
    base_unit: ['count uom', 'inventory uom', 'bom uom', 'uom name', 'uom', 'unit of measure', 'unit'],
    sku: ['item code', 'sku'],
    barcode: ['scan barcode', 'barcode'],
    purchase_vat: ['tax value', 'tax rate', 'vat', 'tax'],
    allergens: ['allergens'],
    sites: ['buyers', 'locations'],
    site: ['buyer name', 'buyer', 'location name', 'location'],
  },
  suppliers: {
    name: ['vendor name', 'vendor', 'supplier name', 'supplier'],
    email: ['vendor email', 'email'],
    phone: ['vendor phone', 'phone'],
    contact_name: ['contact name', 'contact'],
    account_number: ['account number', 'customer number'],
    min_order_value: ['min order value', 'minimum order', 'min order'],
    delivery_days: ['delivery days', 'order days'],
    cutoff_time: ['cutoff time', 'cut off time', 'order cutoff'],
    site: ['buyer name', 'buyer', 'location name', 'location'],
  },
  supplier_items: {
    supplier: ['vendor name', 'vendor', 'supplier name', 'supplier'],
    item: ['item name', 'inventory item name', 'inventory item', 'name'],
    item_sku: ['item code'],
    supplier_sku: ['product code', 'vendor item code', 'vendor code', 'catalog item code'],
    supplier_product_name: ['purchase item name', 'purchase item', 'vendor item name', 'catalog item name'],
    pack_size: ['pack size'],
    inner_qty: ['pack qty', 'pack quantity'],
    pack_qty: ['packs per case'],
    inner_unit: ['purchase uom', 'pack uom'],
    base_unit: ['uom name', 'uom', 'unit'],
    pack_price: ['price', 'pack price', 'case price'],
    price_with_vat: ['price with vat'],
    purchase_vat: ['tax value', 'tax rate', 'vat', 'tax'],
    site: ['buyer name', 'buyer', 'location name', 'location'],
    ...AGREED_ALIASES,
  },
  pars: {
    item: ['item name', 'inventory item name', 'inventory item', 'name'],
    item_sku: ['item code'],
    site: ['buyer name', 'buyer', 'location name', 'location'],
    par_level: ['par level', 'par'],
    reorder_point: ['reorder point', 'reorder level'],
    min_level: ['min on hand', 'minimum on hand'],
  },
  // MarketMan recipe exports (menu items and preps): Recipe Name or Menu Item, Ingredient, Quantity,
  // UOM, Portions.
  recipes: {
    name: ['recipe name', 'recipe', 'menu item', 'prep name', 'name'],
    kind: ['recipe type', 'type', 'kind'],
    type: ['food or drink', 'food type'],
    ingredient: ['ingredient', 'ingredient name', 'item name', 'inventory item', 'inventory item name'],
    item_sku: ['item code', 'sku'],
    qty: ['quantity', 'qty', 'amount'],
    unit: ['uom', 'uom name', 'unit'],
    usable_pct: ['yield %', 'usable %', 'usable'],
    order_types: ['channels', 'order types'],
    yield_qty: ['portions', 'yield', 'servings', 'batch size'],
    yield_unit: ['yield uom', 'portion uom', 'yield unit'],
    made_item: ['prep item', 'output item', 'made item'],
    sites: ['buyers', 'locations', 'sites'],
    till_product: ['pos item', 'menu item name', 'sold as'],
    how: ['how', 'how made', 'how it is made', 'made how', 'supply mode'],
  },
};

/** The heading lists by source ('csv', 'nory', 'marketman'), then kind, then field. */
export const ALIASES = Object.freeze({ csv: CSV_ALIASES, nory: NORY_ALIASES, marketman: MARKETMAN_ALIASES });

/** One heading as a key: case blind, no spaces or punctuation ('UOM Name' -> 'uomname', 'VAT %' -> 'vat%'). */
export const headKey = (h) => String(h ?? '').replace(/^\uFEFF/, '').trim().toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9%#]+/g, '');

// -- which source, which kinds -------------------------------------------------------------------

const MARKETMAN_MARKS = ['vendor', 'vendorname', 'uom', 'uomname', 'productcode', 'bomprice', 'minonhand', 'packspercase', 'scanbarcode',
  'pricewithvat', 'catalogitemcode', 'buyer', 'buyername', 'ismainpurchaseoption', 'storagenames', 'categoryname', 'vendoritemcode', 'packqty', 'taxvalue'];
const NORY_MARKS = ['suppliercode', 'packsize', 'storagearea', 'storageareas', 'countunit', 'countunits', 'itemtype', 'priceperpack', 'invoicename'];
const SERVOS_MARKS = ['baseunit', 'suppliersku', 'innerqty', 'innerunit', 'includesvat', 'priceincludesvat', 'theirname', 'countpack', 'countpacksize',
  'reorderat', 'sites', 'shelflifedays', 'purchasevat', 'eachpackholds', 'unitofthepack', 'orderemail'];

/** Where a file came from, from its heading row: 'marketman', 'nory' or 'csv' (ours, or anything else). */
export function detectSource(headerRow) {
  const keys = new Set((headerRow || []).map(headKey));
  const score = (marks) => marks.filter((m) => keys.has(m)).length;
  const mm = score(MARKETMAN_MARKS), nory = score(NORY_MARKS), ours = score(SERVOS_MARKS);
  if (mm >= 2 && mm > ours && mm >= nory) return 'marketman';
  if (nory >= 2 && nory > ours) return 'nory';
  return 'csv';
}

const aliasesOf = (source) => ALIASES[source] || CSV_ALIASES;

// Field -> column index for one kind: each field takes the first heading its list finds, each
// heading is used once.
function columnsFor(kind, head, aliases) {
  const spec = CSV_COLUMNS[kind];
  const at = {};
  const taken = new Set();
  for (const f of spec.fields) {
    const list = [...(aliases[kind]?.[f] || []), f];
    for (const a of list) {
      const i = head.indexOf(headKey(a));
      if (i >= 0 && !taken.has(i)) { at[f] = i; taken.add(i); break; }
    }
  }
  return at;
}

// 14 Dec 2026: a ONE SITE company's pars need no Site column (every par is for its one site).
const requiredOf = (kind, oneSite = false) => (oneSite && kind === 'pars'
  ? CSV_COLUMNS[kind].required.filter((f) => f !== 'site')
  : CSV_COLUMNS[kind].required);

function missingOf(kind, at, { oneSite = false } = {}) {
  const spec = CSV_COLUMNS[kind];
  const missing = requiredOf(kind, oneSite).filter((f) => at[f] === undefined);
  if (spec.oneOf && !spec.oneOf.some((f) => at[f] !== undefined)) missing.push([...spec.oneOf]);
  return missing;
}

const RECIPE_MARKS = ['recipe', 'recipename', 'ingredient', 'ingredients', 'ingredientname', 'yield', 'portions', 'method', 'menuitem', 'prepname'];
const BRIDGE_MARKS = ['thismuch', 'equals', 'equalsthismuch', 'equalunit', 'equalsunit', 'fromqty', 'toqty', 'fromunit', 'tounit', 'fromamount', 'toamount'];
const SUPPLIER_DETAIL_MARKS = ['email', 'orderemail', 'vendoremail', 'supplieremail', 'phone', 'vendorphone', 'contact', 'contactname', 'accountnumber',
  'deliverydays', 'cutoff', 'cutofftime', 'paymentterms', 'minimumorder', 'minorder', 'minordervalue', 'minimumordervalue', 'orderbytime'];
const ITEM_MARKS = ['unit', 'baseunit', 'uom', 'uomname', 'unitofmeasure', 'category', 'categoryname', 'sku', 'barcode', 'price', 'packprice', 'packsize',
  'pack', 'par', 'parlevel', 'item', 'itemname', 'type', 'vat', 'allergens', 'shelflife', 'productcode', 'suppliercode'];
const ITEM_DESCRIBED = ['base_unit', 'category', 'type', 'sku', 'barcode', 'allergens', 'shelf_life_days', 'count_pack'];

/**
 * The kinds a file can feed, in the order they stage (items before the supplier items and pars that
 * name them). A recipe file: recipes only. A supplier list (contact columns, no item columns):
 * suppliers only. Otherwise: items when the file describes items (a unit, category, type, SKU,
 * barcode, allergens or shelf life), suppliers when it names a supplier, supplier items when it has
 * a supplier, an item and a price, pars when it has an item, a site and a par.
 * oneSite (14 Dec 2026): a one site company's pars need only an item and a par (no Site column).
 */
export function fileKinds(source, headerRow, { oneSite = false } = {}) {
  const head = (headerRow || []).map(headKey);
  const keys = new Set(head);
  if (RECIPE_MARKS.some((m) => keys.has(m))) return ['recipes'];
  // 5.12.100: a unit bridge file names two amounts of one item ('This much' and 'Equals'): bridges only
  if (BRIDGE_MARKS.filter((m) => keys.has(m)).length >= 2) return ['bridges'];
  const aliases = aliasesOf(source);
  if (SUPPLIER_DETAIL_MARKS.some((m) => keys.has(m)) && !ITEM_MARKS.some((m) => keys.has(m))) return ['suppliers'];
  const out = [];
  const items = columnsFor('items', head, aliases);
  const si = columnsFor('supplier_items', head, aliases);
  // in a supplier's price list the SKU is the supplier's, so it alone does not make an item list
  const describes = ITEM_DESCRIBED.filter((f) => !(f === 'sku' && si.supplier !== undefined));
  if (items.name !== undefined && describes.some((f) => items[f] !== undefined)) out.push('items');
  if (si.supplier !== undefined) out.push('suppliers');
  if (!missingOf('supplier_items', si).length) out.push('supplier_items');
  if (!missingOf('pars', columnsFor('pars', head, aliases), { oneSite }).length) out.push('pars');
  if (!out.length && items.name !== undefined) out.push('items');
  return out;
}

// -- rows ----------------------------------------------------------------------------------------

const low = (v) => String(v ?? '').trim().toLowerCase();

// Is this row really one of this kind? An item list that names no supplier on a row makes no
// supplier item there; a row with no par, reorder or min makes no par. A recipe line needs an
// ingredient (its recipe name may come from the line above, filled down in rowsFor).
function hasContent(kind, r, { oneSite = false } = {}) {
  if (kind === 'supplier_items') return !!(r.supplier && r.item);
  if (kind === 'pars') return !!(r.item && (r.site || oneSite) && (r.par_level || r.reorder_point || r.min_level));
  if (kind === 'recipes') return !!(r.name && (r.ingredient || r.yield_qty || r.made_item || r.till_product));
  if (kind === 'bridges') return !!(r.item || r.item_sku);
  return !!r.name;
}

const priceKey = (r) => { const m = moneyOf(r.pack_price ?? r.price_with_vat); return Number.isFinite(m.amount) ? m.amount : String(r.pack_price ?? r.price_with_vat ?? ''); };

// Rows with the same key are one row: later rows fill what the first left empty, and site names
// add up (an export with one row per site and supplier lists an item once per row).
// perSite (Nory, MarketMan exports, one row per location): a supplier item's first row is the
// company price; another site's row is kept as that site's own price only when its price differs.
// In a ServOS file a Site on a price row always means the price at that site.
// oneSite (14 Dec 2026): a one site company has one site, so the site a row names does not split it: one
// par per item, one price per supplier item. Which rows give it (review fix, 14 Dec 2026): the venue's
// own rows (a row that names the venue by its ServOS name or id, or names no site), and the rows of
// other sites are left out (leftOut counts them). Only when no row names the venue are the rows of the
// first site the file names used (borrowed: its name, once an item), and the check screen says so. Later
// rows of the site used fill what its first row left empty, never a row of another site.
// oneSite may be true (no name known: a row with no site is the venue's) or the site { id, name }.
function dedupe(kind, rows, { perSite = false, oneSite = false } = {}) {
  if (oneSite && (kind === 'pars' || kind === 'supplier_items')) return dedupeOneSite(kind, rows, { perSite, oneSite });
  const siteOf = (r) => ((perSite && kind === 'supplier_items') || oneSite ? '' : low(r.site));
  const keyOf = {
    items: (r) => `${low(r.name)}|${unitOf(r.base_unit) || low(r.base_unit)}|${low(r.sku)}`,
    suppliers: (r) => low(r.name),
    supplier_items: (r) => (r.supplier_sku
      ? `${low(r.supplier)}|sku|${low(r.supplier_sku)}|${siteOf(r)}`
      : `${low(r.supplier)}|${low(r.item)}|${low(r.item_sku)}|${low(r.pack_size)}|${low(r.pack_qty)}|${low(r.inner_qty)}|${low(r.inner_unit)}|${siteOf(r)}`),
    pars: (r) => `${low(r.item)}|${low(r.item_sku)}|${siteOf(r)}`,
    recipes: (r) => low(r.name),
    // one bridge of an item per pair of units, written either way round
    bridges: (r) => `${low(r.item)}|${low(r.item_sku)}|${[unitOf(r.from_unit) || low(r.from_unit), unitOf(r.to_unit) || low(r.to_unit)].sort().join('=')}`,
  }[kind];
  // the site names of folded rows are kept (_sites): items and suppliers go where their rows say; for a
  // one site company every kind keeps them, only so the check screen can name a site the file calls another
  const collects = kind === 'items' || kind === 'suppliers' || (oneSite && (kind === 'pars' || kind === 'supplier_items'));
  const byKey = new Map();
  const ownPrices = new Map();
  let merged = 0;
  for (const r of rows) {
    const k = keyOf(r);
    const first = byKey.get(k);
    if (!first) {
      const row = { ...r, _sites: r.site && collects ? [r.site] : [] };
      if (perSite && kind === 'supplier_items') delete row.site;
      byKey.set(k, row);
      continue;
    }
    if (perSite && !oneSite && kind === 'supplier_items' && r.site && priceKey(r) !== priceKey(first)) {
      const own = `${k}|${low(r.site)}`;
      if (!ownPrices.has(own)) { ownPrices.set(own, { ...r, _sites: [] }); continue; }
    }
    merged++;
    for (const [f, v] of Object.entries(r)) {
      if (f === '_row' || (perSite && kind === 'supplier_items' && f === 'site')) continue;
      if (first[f] === undefined || first[f] === '') first[f] = v;
    }
    if (r.site && collects && !first._sites.some((x) => low(x) === low(r.site))) first._sites.push(r.site);
  }
  return { rows: [...byKey.values(), ...ownPrices.values()].sort((a, b) => a._row - b._row), merged };
}

// The one site fold of pars and prices (dedupe, oneSite): rows grouped by what they are (never by site),
// then each group gives one row from the venue's own rows, else from the first site the file names.
function dedupeOneSite(kind, rows, { perSite = false, oneSite = true } = {}) {
  const ownName = oneSite && typeof oneSite === 'object' ? low(oneSite.name) : '';
  const ownId = oneSite && typeof oneSite === 'object' && oneSite.id != null ? String(oneSite.id).trim() : '';
  const isOwn = (r) => {
    const t = String(r.site ?? '').trim();
    return !t || (!!ownName && low(t) === ownName) || (!!ownId && t === ownId) || /^all( sites)?$/i.test(t);
  };
  const keyOf = kind === 'pars'
    ? (r) => `${low(r.item)}|${low(r.item_sku)}`
    : (r) => (r.supplier_sku
      ? `${low(r.supplier)}|sku|${low(r.supplier_sku)}`
      : `${low(r.supplier)}|${low(r.item)}|${low(r.item_sku)}|${low(r.pack_size)}|${low(r.pack_qty)}|${low(r.inner_qty)}|${low(r.inner_unit)}`);
  const groups = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const out = [];
  const borrowed = [];
  let merged = 0;
  let leftOut = 0;          // rows of other sites left out because the venue has its own row
  let borrowedLeftOut = 0;  // rows of other sites left out where the first site's rows were used
  for (const group of groups.values()) {
    const mine = group.filter(isOwn);
    let use = mine;
    if (!mine.length) {
      const first = String(group[0].site ?? '').trim();
      use = group.filter((r) => low(r.site) === low(first));
      borrowed.push(first);
      borrowedLeftOut += group.length - use.length;
    } else leftOut += group.length - use.length;
    merged += use.length - 1;
    // every site name the group carries, so the check screen can name the sites the file calls another
    const names = [];
    for (const r of group) { const t = String(r.site ?? '').trim(); if (t && !names.some((x) => low(x) === low(t))) names.push(t); }
    const row = { ...use[0], _sites: names };
    if (perSite && kind === 'supplier_items') delete row.site;
    for (const r of use.slice(1)) {
      for (const [f, v] of Object.entries(r)) {
        if (f === '_row' || f === 'site') continue;
        if (row[f] === undefined || row[f] === '') row[f] = v;
      }
    }
    out.push(row);
  }
  return { rows: out.sort((a, b) => a._row - b._row), merged, leftOut, borrowedLeftOut, borrowed };
}

/**
 * The rows of one kind from a parsed table (first row = headings), by one source's heading list.
 * Answer { rows, missing, unknown, merged }: rows are objects of our fields (text as typed, plus
 * `_row`, the line in the file); missing: required fields with no column (a list inside means "one
 * of these"); unknown: headings this kind did not use; merged: repeated rows folded into the first.
 * oneSite (14 Dec 2026): a one site company (pars need no site; a site never splits a row: dedupe). It may
 * be the site { id, name }: then a par or price row that names the venue wins over another site's row, and
 * the answer also has leftOut (rows of other sites left out because the venue has its own row),
 * borrowed (one site name an item whose rows were all another site's: the first site the file names for
 * it) and borrowedLeftOut (the rows of the other sites of those items, left out).
 */
export function rowsFor(source, kind, table, { oneSite = false } = {}) {
  const k = fileKind(kind);
  const spec = k ? CSV_COLUMNS[k] : null;
  if (!spec) return { rows: [], missing: [], unknown: [], merged: 0 };
  if (!Array.isArray(table) || !table.length) return { rows: [], missing: missingOf(k, {}, { oneSite }), unknown: [], merged: 0 };
  const head = table[0].map(headKey);
  const at = columnsFor(k, head, aliasesOf(source));
  const used = new Set(Object.values(at));
  const unknown = table[0].map((h, i) => (used.has(i) || !String(h ?? '').trim() ? null : String(h).trim())).filter(Boolean);
  const missing = missingOf(k, at, { oneSite });
  const raw = [];
  let lastName = null;
  table.slice(1).forEach((r, idx) => {
    const o = { _row: idx + 2 };
    for (const [f, i] of Object.entries(at)) { const v = String(r?.[i] ?? '').trim(); if (v !== '') o[f] = v; }
    // a recipe file writes the name once and leaves it empty on the lines under it: fill it down
    if (k === 'recipes') { if (o.name) lastName = o.name; else if (lastName && o.ingredient) o.name = lastName; }
    if (hasContent(k, o, { oneSite })) raw.push(o);
  });
  // recipe lines are never folded: every ingredient line stays (toStageRows groups them by recipe)
  if (k === 'recipes') return { rows: raw, missing, unknown, merged: 0 };
  const { rows, merged, leftOut = 0, borrowedLeftOut = 0, borrowed = [] } = dedupe(k, raw, { perSite: source === 'nory' || source === 'marketman', oneSite });
  return { rows, missing, unknown, merged, leftOut, borrowedLeftOut, borrowed };
}

/** A ServOS CSV of one kind ('items', 'suppliers', 'supplier_items', 'pars', 'recipes'). */
export function csvRowsFor(kind, table) { return rowsFor('csv', kind, table); }
/** A Nory export of one kind. */
export function mapNory(kind, table) { return rowsFor('nory', kind, table); }
/** A MarketMan export of one kind. */
export function mapMarketMan(kind, table) { return rowsFor('marketman', kind, table); }

/**
 * A whole file: every kind it can feed (fileKinds), or the kinds asked for.
 * Answer { source, kinds: { [kind]: { rows, missing, merged } }, order: [kind], unknown: [heading] },
 * unknown being the headings no kind used.
 * oneSite (14 Dec 2026): the file is for a ONE SITE company: pars need no Site column, and the site a row
 * names never splits it (stageFile's oneSite then puts every row at that one site). Give the site
 * { id, name } (true still works): a par or price row that names the venue then wins over the rows of
 * other sites (dedupe), and kinds.pars / kinds.supplier_items say leftOut and borrowed.
 */
export function mapFile(table, { source = null, kinds = null, oneSite = false } = {}) {
  const header = Array.isArray(table) && table.length ? table[0] : [];
  const src = source || detectSource(header);
  const order = (kinds && kinds.length ? kinds.map(fileKind).filter(Boolean) : fileKinds(src, header, { oneSite }));
  const out = {};
  const usedBy = new Set();
  for (const k of order) {
    const r = rowsFor(src, k, table, { oneSite });
    out[k] = { rows: r.rows, missing: r.missing, merged: r.merged, leftOut: r.leftOut || 0, borrowedLeftOut: r.borrowedLeftOut || 0, borrowed: r.borrowed || [] };
    const head = header.map(headKey);
    for (const i of Object.values(columnsFor(k, head, aliasesOf(src)))) usedBy.add(i);
  }
  const unknown = header.map((h, i) => (usedBy.has(i) || !String(h ?? '').trim() ? null : String(h).trim())).filter(Boolean);
  return { source: src, kinds: out, order, unknown };
}

// -- values ----------------------------------------------------------------------------------------

const UNIT_WORDS = {
  each: ['each', 'ea', 'unit', 'units', 'pc', 'pcs', 'piece', 'pieces', 'item', 'items', 'btl', 'bottle', 'bottles', 'can', 'cans', 'tin', 'tins', 'jar', 'jars', 'portion', 'portions'],
  dozen: ['dozen', 'dz', 'doz'],
  g: ['g', 'gr', 'gm', 'gms', 'gram', 'grams', 'gramme', 'grammes'],
  kg: ['kg', 'kgs', 'kilo', 'kilos', 'kilogram', 'kilograms'],
  mg: ['mg', 'milligram', 'milligrams'],
  oz: ['oz', 'ounce', 'ounces'],
  lb: ['lb', 'lbs', 'pound', 'pounds'],
  ml: ['ml', 'mls', 'millilitre', 'millilitres', 'milliliter', 'milliliters'],
  cl: ['cl', 'centilitre', 'centilitres', 'centiliter'],
  l: ['l', 'lt', 'ltr', 'ltrs', 'litre', 'litres', 'liter', 'liters'],
  floz: ['floz', 'fl oz', 'fluid ounce', 'fluid ounces'],
  pt: ['pt', 'pint', 'pints'],
  gal: ['gal', 'gallon', 'gallons'],
};
const UNIT_BY_WORD = new Map(Object.entries(UNIT_WORDS).flatMap(([code, words]) => words.map((w) => [w.replace(/\s+/g, ''), code])));

// 5.12.57 (US basics batch 7): at a US site a gallon, a pint and a fl oz are the US ones, and a
// quart, a cup and '#' (pounds) are read too. The UK imperial ones stay readable by name.
const US_UNIT_WORDS = {
  floz_us: ['floz', 'fl oz', 'fl. oz', 'fluid ounce', 'fluid ounces', 'us fl oz'],
  cup_us: ['cup', 'cups'],
  pt_us: ['pt', 'pts', 'pint', 'pints', 'us pint'],
  qt_us: ['qt', 'qts', 'quart', 'quarts'],
  gal_us: ['gal', 'gals', 'gallon', 'gallons', 'us gallon'],
  lb: ['#'],
  floz: ['uk fl oz', 'imperial fl oz'],
  pt: ['uk pint', 'imperial pint'],
  gal: ['uk gallon', 'imperial gallon'],
};
const US_UNIT_BY_WORD = new Map(Object.entries(US_UNIT_WORDS).flatMap(([code, words]) => words.map((w) => [w.replace(/[\s.]+/g, ''), code])));

/**
 * A unit as typed ('KG', 'Litre', 'EA', 'btl') to our code ('kg', 'l', 'each'); null for none; undefined when not a unit.
 * currency: the site's (5.12.57): a USD site reads 'gallon' as the US gallon (gal_us); any other
 * site reads exactly as before.
 */
export function unitOf(text, currency = null) {
  const t = String(text ?? '').trim().toLowerCase().replace(/\.$/, '').replace(/\s+/g, '');
  if (!t) return null;
  if (isUsSite(currency)) {
    const us = US_UNIT_BY_WORD.get(t.replace(/\./g, ''));
    if (us) return us;
  }
  const code = UNIT_BY_WORD.get(t) || (isKnownUnit(t) ? normUnit(t) : null);
  return code || undefined;
}

/** A number as typed ('12', '1,250.5', ' 3 '); null for empty, NaN for junk. */
export function numberOf(text) {
  const t = String(text ?? '').trim().replace(/,(?=\d{3}(\D|$))/g, '');
  if (t === '') return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : Number.NaN;
}

const SYMBOL_CURRENCY = { '\u00a3': 'GBP', $: 'USD', '\u20ac': 'EUR' };
const CURRENCY_CODE = /\b(GBP|USD|EUR|CAD|AUD|NZD|CHF|SEK|NOK|DKK|PLN|AED|SGD|HKD|JPY|ZAR)\b/i;

/** A price as typed ('\u00a31.38', '1,234.50', 'USD 3.35', '2.50 EUR'): { amount, currency }; amount null for empty, NaN for junk or below 0. */
export function moneyOf(text) {
  let t = String(text ?? '').trim();
  if (!t) return { amount: null, currency: null };
  let currency = null;
  const sym = t.match(/[\u00a3$\u20ac]/);
  if (sym) currency = SYMBOL_CURRENCY[sym[0]];
  const code = t.match(CURRENCY_CODE);
  if (code) currency = code[1].toUpperCase();
  t = t.replace(/[\u00a3$\u20ac]/g, '').replace(CURRENCY_CODE, '').trim();
  const v = numberOf(t);
  if (v === null) return { amount: currency ? Number.NaN : null, currency };
  return { amount: Number.isFinite(v) && v >= 0 ? v : Number.NaN, currency };
}

/** VAT as typed ('20%', '20', '0.2', 'Standard 20%', 'zero', 'exempt') to a rate (0.2); null for empty; NaN for junk. */
export function vatRateOf(text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t) return null;
  if (/^(zero|exempt|none|nil|no vat|0%?)$/.test(t)) return 0;
  const m = t.match(/(\d+(?:\.\d+)?)/);
  if (!m) return Number.NaN;
  const v = Number(m[1]);
  if (!Number.isFinite(v) || v < 0 || v >= 100) return Number.NaN;
  // 0.2 is a rate, 20 is a percent: no VAT rate anywhere is below 1%
  return v > 0 && v < 1 && !t.includes('%') ? v : Math.round(v * 10000) / 1000000;
}

/** Yes or no as typed ('Yes', 'inc', 'true', '1' / 'No', 'ex', 'false', '0'); null for empty; undefined for junk. */
export function yesNoOf(text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t) return null;
  if (/^(y|yes|true|1|inc|inc vat|incl|included|including vat)$/.test(t)) return true;
  if (/^(n|no|false|0|ex|ex vat|excl|excluded|excluding vat)$/.test(t)) return false;
  return undefined;
}

/** A time as typed ('14:00', '14.00', '1400', '2pm', '2:30 pm', '14:00:00') to 'HH:MM'; null for empty; undefined for junk. */
export function timeOf(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!t) return null;
  let m = t.match(/^(\d{1,2})(?:[:.](\d{2}))?(am|pm)$/);
  let h, mi;
  if (m) {
    h = Number(m[1]); mi = Number(m[2] || 0);
    if (h < 1 || h > 12) return undefined;
    if (m[3] === 'am') h = h === 12 ? 0 : h; else h = h === 12 ? 12 : h + 12;
  } else if ((m = t.match(/^(\d{1,2})[:.](\d{2})(?::\d{2})?$/))) {
    h = Number(m[1]); mi = Number(m[2]);
  } else if ((m = t.match(/^(\d{2})(\d{2})$/))) {
    h = Number(m[1]); mi = Number(m[2]);
  } else return undefined;
  if (h > 23 || mi > 59) return undefined;
  return `${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`;
}

const WEEK = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

/**
 * Delivery days as typed ('Mon;Wed;Fri', 'Monday, Thursday', 'Mon-Fri', 'Mon to Sat', 'Daily',
 * 'Weekdays') to day codes in week order; [] for empty; { days, bad } with the words not read.
 */
export function daysOf(text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t) return { days: [], bad: [] };
  if (/^(daily|every ?day|all|7 days)$/.test(t)) return { days: [...WEEK], bad: [] };
  if (/^(weekdays|mon ?- ?fri)$/.test(t)) return { days: WEEK.slice(0, 5), bad: [] };
  const set = new Set();
  const bad = [];
  for (const part of t.split(/[;,/|&]+|\s+and\s+/).map((x) => x.trim()).filter(Boolean)) {
    const range = part.match(/^([a-z0-9]+)\s*(?:-|to)\s*([a-z0-9]+)$/);
    if (range) {
      const a = normDay(range[1]), b = normDay(range[2]);
      if (!a || !b) { bad.push(part); continue; }
      let i = WEEK.indexOf(a);
      for (let n = 0; n < 7; n++) { set.add(WEEK[i]); if (WEEK[i] === b) break; i = (i + 1) % 7; }
      continue;
    }
    const words = part.split(/\s+/);
    for (const w of words) { const d = normDay(w); if (d) set.add(d); else bad.push(w); }
  }
  return { days: WEEK.filter((d) => set.has(d)), bad };
}

/**
 * A pack as typed ('6 x 1L', '12x330 ml', '2 x 2.5kg', '5kg', 'Case of 12', '24') to
 * { pack_qty, inner_qty, inner_unit } (inner_unit null when not written); null for empty;
 * undefined when it cannot be read.
 */
export function packOf(text, currency = null) {
  const us = isUsSite(currency);
  // 5.12.57: a US site also writes '4/1 gal', 'cs of 12', 'cs 12' and '50#' (pounds)
  let t = String(text ?? '').trim().toLowerCase().replace(/\u00d7/g, 'x');
  if (us) t = t.replace(/^(\d+(?:\.\d+)?)\s*\/\s*(?=\d)/, '$1 x ');
  if (!t) return null;
  const n = '(\\d+(?:\\.\\d+)?)';
  const w = us ? '([a-z#][a-z .#]*)' : '([a-z][a-z .]*)';
  let m = t.match(new RegExp(`^${n}\\s*[x*]\\s*${n}\\s*${w}?$`));
  if (m) {
    const u = m[3] ? unitOf(m[3], currency) : null;
    return u === undefined ? undefined : { pack_qty: Number(m[1]), inner_qty: Number(m[2]), inner_unit: u };
  }
  m = t.match(new RegExp(us ? `^(?:case|cs|pack|box|tray|crate)(?: of)? ${n}(?:\\s*${w})?$` : `^(?:case|pack|box|tray|crate) of ${n}(?:\\s*${w})?$`));
  if (m) {
    const u = m[2] ? unitOf(m[2], currency) : null;
    return u === undefined ? undefined : { pack_qty: Number(m[1]), inner_qty: 1, inner_unit: u };
  }
  m = t.match(new RegExp(`^${n}\\s*${w}?$`));
  if (m) {
    const u = m[2] ? unitOf(m[2], currency) : null;
    return u === undefined ? undefined : { pack_qty: 1, inner_qty: Number(m[1]), inner_unit: u };
  }
  return undefined;
}

const ITEM_TYPES = {
  food: ['food', 'foods', 'kitchen', 'food cost'],
  drink: ['drink', 'drinks', 'beverage', 'beverages', 'bev', 'wet', 'liquor', 'alcohol', 'beer', 'wine', 'spirits', 'soft drinks', 'coffee', 'tea', 'bar'],
  other: ['other', 'packaging', 'non food', 'non-food', 'nonfood', 'cleaning', 'consumables', 'disposables', 'sundries', 'chemicals'],
};
const TYPE_BY_WORD = new Map(Object.entries(ITEM_TYPES).flatMap(([t, words]) => words.map((w) => [w, t])));

/** A type as typed ('Food', 'Beverage', 'Packaging') to 'food', 'drink' or 'other'; null for empty; undefined when not one. */
export function typeOf(text) {
  const t = String(text ?? '').trim().toLowerCase();
  if (!t) return null;
  return TYPE_BY_WORD.get(t) || undefined;
}

const RECIPE_KINDS = {
  dish: ['dish', 'dishes', 'menu', 'menu item', 'menu recipe', 'plate', 'product', 'sale', 'sales', 'sold'],
  batch: ['batch', 'batches', 'batch recipe', 'bulk', 'production'],
  prep: ['prep', 'preps', 'prep recipe', 'sub recipe', 'sub-recipe', 'subrecipe', 'component', 'intermediate'],
};
const RECIPE_KIND_BY_WORD = new Map(Object.entries(RECIPE_KINDS).flatMap(([k, words]) => words.map((w) => [w, k])));

/** A recipe kind as typed ('Dish', 'BATCH', 'Sub recipe') to 'dish', 'batch' or 'prep'; null for empty; undefined when not one. */
export function recipeKindOf(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(/[\s_]+/g, ' ');
  if (!t) return null;
  return RECIPE_KIND_BY_WORD.get(t) || RECIPE_KIND_BY_WORD.get(t.replace(/-/g, ' ')) || undefined;
}

const FOOD_KINDS = {
  food: ['food', 'foods', 'kitchen', 'eat', 'meal', 'meals'],
  drink: ['drink', 'drinks', 'beverage', 'beverages', 'bev', 'wet', 'bar', 'coffee', 'tea', 'alcohol', 'beer', 'wine', 'spirits', 'soft drinks'],
  meal_deal: ['meal deal', 'meal_deal', 'meal-deal', 'deal', 'combo', 'bundle', 'set meal', 'set menu'],
};
const FOOD_KIND_BY_WORD = new Map(Object.entries(FOOD_KINDS).flatMap(([k, words]) => words.map((w) => [w, k])));

// 5.12.206: how a site gets a made item (the How column of a Prep or Batch recipe)
const HOWS = {
  batches: ['made here', 'made in batches', 'batches', 'batch', 'made', 'make here'],
  to_order: ['made to order', 'to order', 'to_order', 'make to order'],
  bought: ['bought in', 'bought', 'buy in', 'purchased'],
};
const HOW_BY_WORD = new Map(Object.entries(HOWS).flatMap(([k, words]) => words.map((w) => [w, k])));

/** A How as typed ('Made here', 'Made to order', 'Bought in') to 'batches', 'to_order' or 'bought'; null for empty; undefined when not one. */
export function howOf(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  if (!t) return null;
  return HOW_BY_WORD.get(t) || HOW_BY_WORD.get(t.replace(/ /g, '_')) || undefined;
}

/** A recipe type as typed ('Food', 'Beverage', 'Meal deal') to 'food', 'drink' or 'meal_deal'; null for empty; undefined when not one. */
export function foodKindOf(text) {
  const t = String(text ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!t) return null;
  return FOOD_KIND_BY_WORD.get(t) || undefined;
}

/** A percent as typed ('92', '92%', '0.92' is NOT read as 92) to a number from 0 to 100; null for empty; NaN for junk. */
export function pctOf(text) {
  const t = String(text ?? '').replace('%', '').trim();
  if (t === '') return null;
  const v = Number(t);
  if (!Number.isFinite(v) || v < 0 || v > 100) return Number.NaN;
  return v;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthOf = (w) => { const i = MONTHS.indexOf(String(w || '').slice(0, 3).toLowerCase()); return i < 0 ? null : i + 1; };
const pad2 = (v) => String(v).padStart(2, '0');
// 'YYYY-MM-DD' when the day is on the calendar (no 31 Feb, no month 13), else undefined
function realDay(y, m, d) {
  const yy = Number(y) < 100 ? 2000 + Number(y) : Number(y);
  if (!Number.isInteger(yy) || !Number.isInteger(m) || !Number.isInteger(d) || yy < 2000 || yy > 2199) return undefined;
  const t = new Date(Date.UTC(yy, m - 1, d));
  if (t.getUTCFullYear() !== yy || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return undefined;
  return `${yy}-${pad2(m)}-${pad2(d)}`;
}

/**
 * 20270128b: a date as typed to 'YYYY-MM-DD'; null for empty; undefined when it is not a real day.
 * '2027-03-31', '31 Mar 2027', 'Mar 31, 2027', 'March 31 2027' read the same everywhere. A day of
 * numbers only reads the venue's way: '31/03/2027' (day first) at a UK venue, '03/31/2027' (month
 * first) at a US one (currency USD), the way a spreadsheet there writes it. Years from 2000.
 */
export function dateOf(text, currency = null) {
  const t = String(text ?? '').trim().replace(/\s+/g, ' ');
  if (!t) return null;
  let m = t.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (m) return realDay(m[1], Number(m[2]), Number(m[3]));
  m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (m) return isUsSite(currency) ? realDay(m[3], Number(m[1]), Number(m[2])) : realDay(m[3], Number(m[2]), Number(m[1]));
  m = t.match(/^(\d{1,2})(?:st|nd|rd|th)? ([a-z]+)\.?,? (\d{4})$/i);
  if (m && monthOf(m[2])) return realDay(m[3], monthOf(m[2]), Number(m[1]));
  m = t.match(/^([a-z]+)\.? (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/i);
  if (m && monthOf(m[1])) return realDay(m[3], monthOf(m[1]), Number(m[2]));
  return undefined;
}

/** Order types as typed ('Takeaway; Delivery', 'dine-in, takeaway') to lower case words, once each; [] for empty. */
export function orderTypesOf(text) {
  const out = [];
  for (const part of String(text ?? '').split(/[;,/|]+|\s+and\s+/i).map((x) => x.trim().toLowerCase()).filter(Boolean)) {
    if (!out.includes(part)) out.push(part);
  }
  return out;
}

/** Allergens as typed ('Milk; Gluten, soya') to the 14 ids; { ids, bad } (bad: words that are not one of the 14). */
export function allergensOf(text) {
  const t = String(text ?? '').trim();
  if (!t || /^(none|n\/a|na|-|no)$/i.test(t)) return { ids: [], bad: [] };
  const ids = [];
  const bad = [];
  for (const part of t.split(/[;,/|]+|\s+and\s+/i).map((x) => x.trim()).filter(Boolean)) {
    const id = normaliseAllergenId(part);
    if (isUkAllergen(id)) { if (!ids.includes(id)) ids.push(id); } else bad.push(part);
  }
  return { ids, bad };
}

/** The site names to ids map, from a Map, an object, or a list of { id, name }. Keys are lower case. */
export function siteLookup(siteIdByName) {
  const out = new Map();
  if (!siteIdByName) return out;
  const add = (name, id) => { if (name && id) out.set(String(name).trim().toLowerCase(), String(id)); };
  if (siteIdByName instanceof Map) for (const [n, id] of siteIdByName) add(n, id);
  else if (Array.isArray(siteIdByName)) for (const s of siteIdByName) add(s?.name, s?.id);
  else for (const [n, id] of Object.entries(siteIdByName)) add(n, id);
  return out;
}

/** A sites cell ('All', 'North; South', a list) to { ids, unknown }; ids null when the cell is empty (the job's sites). */
export function sitesOf(cell, lookup) {
  const names = Array.isArray(cell) ? cell : String(cell ?? '').split(/[;|]+/);
  const list = names.map((x) => String(x ?? '').trim()).filter(Boolean);
  if (!list.length) return { ids: null, unknown: [] };
  const map = lookup instanceof Map ? lookup : siteLookup(lookup);
  if (list.some((n) => /^all( sites)?$/i.test(n))) return { ids: [...new Set(map.values())], unknown: [] };
  const ids = [];
  const unknown = [];
  const known = new Set(map.values());
  for (const n of list) {
    const id = map.get(n.toLowerCase()) || (known.has(n) ? n : null);
    if (id) { if (!ids.includes(id)) ids.push(id); } else unknown.push(n);
  }
  return { ids, unknown };
}

// -- staged rows ---------------------------------------------------------------------------------

/**
 * Row numbers of a file of more than one kind: each kind in its own block, so the database (which
 * imports in row number order) makes every item before the supplier items and pars that name it.
 * fileRowOf gives the line in the file back.
 */
export const KIND_BLOCK = Object.freeze({ item: 1000000, supplier: 2000000, supplier_item: 3000000, par: 4000000, recipe: 5000000, bridge: 6000000 });
export const fileRowOf = (rowNo) => (Number.isFinite(Number(rowNo)) ? Number(rowNo) % 1000000 : null);

const str = (v) => { const t = String(v ?? '').trim(); return t === '' ? null : t; };
const say = (problems, row, kind, words) => { if (Array.isArray(problems)) problems.push({ row, kind, words: `Row ${row}: ${words}` }); };

// 14 Dec 2026: a ONE SITE company ({ id, name }): the site names a row carries, split as sitesOf splits a
// cell. Every name that is not that site's own (and not 'All') is kept in `others` (a Set), so the check
// screen can say once that the file names another site and every row is read as the one site.
function noteOtherSites(cells, oneSite, others) {
  if (!oneSite || !(others instanceof Set)) return;
  const own = low(oneSite.name);
  for (const cell of cells) {
    const names = Array.isArray(cell) ? cell : String(cell ?? '').split(/[;|]+/);
    for (const n of names) {
      const t = String(n ?? '').trim();
      if (t && low(t) !== own && t !== String(oneSite.id) && !/^all( sites)?$/i.test(t)) others.add(t);
    }
  }
}

// One number field: null when empty, the words when it is not a number or below 0.
function amount(r, f, problems, kind, label) {
  const v = numberOf(r[f]);
  if (v === null) return null;
  if (!Number.isFinite(v) || v < 0) { say(problems, r._row, kind, `"${r[f]}" is not a ${label}. Left empty.`); return null; }
  return v;
}

// 5.12.57: cur is the site's currency: a US site reads US units and says 'tax' for VAT.
function itemData(r, problems, cur = null) {
  const tw = stockTaxWords(cur);
  const unit = unitOf(r.base_unit, cur);
  if (unit === undefined) say(problems, r._row, 'item', `"${r.base_unit}" is not a unit we know (each, g, kg, ml, l and so on). Left empty.`);
  const type = typeOf(r.type);
  if (type === undefined) say(problems, r._row, 'item', `type "${r.type}" is not Food, Drink or Other. Left empty.`);
  const vat = vatRateOf(r.purchase_vat);
  if (Number.isNaN(vat)) say(problems, r._row, 'item', `"${r.purchase_vat}" is not a ${tw.tax} rate. Left empty.`);
  const al = allergensOf(r.allergens);
  if (al.bad.length) say(problems, r._row, 'item', `${al.bad.map((b) => `"${b}"`).join(', ')} ${al.bad.length === 1 ? 'is' : 'are'} not one of the 14 allergens. Left out.`);
  const shelf = amount(r, 'shelf_life_days', problems, 'item', 'number of days');
  let countPack = null;
  if (r.count_pack || r.count_pack_size) {
    const p = packOf(r.count_pack_size, cur);
    let qty = null;
    if (p) {
      const factor = p.inner_unit && unit ? globalFactor(p.inner_unit, unit) : 1;
      if (factor != null && (!p.inner_unit || unit)) qty = Math.round(p.pack_qty * p.inner_qty * factor * 1e6) / 1e6;
    }
    if (qty > 0) countPack = { name: str(r.count_pack) || str(r.count_pack_size), qty_in_base: qty };
    else say(problems, r._row, 'item', `the pack people count in needs a size in ${unit || 'the base unit'}. Left out.`);
  }
  return {
    name: str(r.name), category: str(r.category), base_unit: unit || null, type: type || null, sku: str(r.sku), barcode: str(r.barcode),
    purchase_vat_rate: Number.isNaN(vat) ? null : vat, allergens: al.ids,
    shelf_life_days: shelf == null ? null : Math.round(shelf), count_pack: countPack,
  };
}

function supplierData(r, problems) {
  const terms = String(r.payment_terms_days ?? '').match(/\d+/);
  if (str(r.payment_terms_days) && !terms) say(problems, r._row, 'supplier', `"${r.payment_terms_days}" is not a number of days. Left empty.`);
  const min = moneyOf(r.min_order_value);
  if (Number.isNaN(min.amount)) say(problems, r._row, 'supplier', `"${r.min_order_value}" is not an amount. Left empty.`);
  const days = daysOf(r.delivery_days);
  if (days.bad.length) say(problems, r._row, 'supplier', `${days.bad.map((b) => `"${b}"`).join(', ')} ${days.bad.length === 1 ? 'is' : 'are'} not a day. Left out.`);
  const cut = timeOf(r.cutoff_time);
  if (cut === undefined) say(problems, r._row, 'supplier', `"${r.cutoff_time}" is not a time such as 14:00. Left empty.`);
  return {
    name: str(r.name), email: str(r.email), phone: str(r.phone), contact_name: str(r.contact_name),
    payment_terms_days: terms ? Number(terms[0]) : null, account_number: str(r.account_number),
    min_order_value: Number.isFinite(min.amount) ? min.amount : null, delivery_days: days.days, cutoff_time: cut || null,
  };
}

function supplierItemData(r, problems, cur = null) {
  const kind = 'supplier_item';
  const tw = stockTaxWords(cur);
  // the pack: its own columns win, then a pack size ('6 x 1L'), then the item's unit
  const pack = packOf(r.pack_size, cur);
  if (pack === undefined) say(problems, r._row, kind, `could not read the pack size "${r.pack_size}".`);
  const packQty = amount(r, 'pack_qty', problems, kind, 'number') ?? pack?.pack_qty ?? 1;
  const innerQty = amount(r, 'inner_qty', problems, kind, 'number') ?? pack?.inner_qty ?? 1;
  let unit = r.inner_unit ? unitOf(r.inner_unit, cur) : null;
  if (unit === undefined) { say(problems, r._row, kind, `"${r.inner_unit}" is not a unit we know. Left empty.`); unit = null; }
  if (!unit) unit = pack?.inner_unit || null;
  if (!unit) { const b = unitOf(r.base_unit, cur); unit = b || null; }
  // the price: ex VAT when written so, else the price with VAT
  let price = moneyOf(r.pack_price);
  let inc = yesNoOf(r.includes_vat);
  if (inc === undefined) { say(problems, r._row, kind, `"${r.includes_vat}" is not yes or no. Read as no.`); inc = null; }
  if (price.amount === null && str(r.price_with_vat)) { price = moneyOf(r.price_with_vat); inc = true; }
  if (Number.isNaN(price.amount)) say(problems, r._row, kind, `"${r.pack_price ?? r.price_with_vat}" is not a price.`);
  const vat = vatRateOf(r.purchase_vat);
  if (Number.isNaN(vat)) say(problems, r._row, kind, `"${r.purchase_vat}" is not a ${tw.tax} rate. Left empty.`);
  const own = str(r.currency);
  const currency = own && /^[A-Za-z]{3}$/.test(own) ? own.toUpperCase() : price.currency;
  if (own && !/^[A-Za-z]{3}$/.test(own)) say(problems, r._row, kind, `"${own}" is not a currency such as ${isUsSite(cur) ? 'USD' : 'GBP'}. Left empty.`);
  const described = str(r.pack_description) || str(r.pack_size) || `${packQty} x ${innerQty}${unit ? ` ${unit}` : ''}`;
  // 20270128b: the agreed price terms, only when the file gives them (an empty cell leaves the pack as it is)
  const until = dateOf(r.agreed_until, cur);
  if (until === undefined) say(problems, r._row, kind, `"${r.agreed_until}" is not a date such as ${isUsSite(cur) ? '03/31/2027' : '31/03/2027'}. Agreed until is left empty.`);
  const allowed = pctOf(r.allowed_diff_pct);
  if (Number.isNaN(allowed)) say(problems, r._row, kind, `"${r.allowed_diff_pct}" is not a number from 0 to 100. Allowed difference is left empty.`);
  return {
    supplier: str(r.supplier), item: str(r.item), item_sku: str(r.item_sku), supplier_sku: str(r.supplier_sku),
    supplier_product_name: str(r.supplier_product_name), pack_description: described,
    pack_qty: packQty, inner_qty: innerQty, inner_unit: unit,
    pack_price: Number.isFinite(price.amount) ? price.amount : null, currency: currency || null,
    purchase_vat_rate: Number.isNaN(vat) ? null : vat, price_includes_tax: inc === true, site: str(r.site),
    ...(until ? { agreed_until: until } : {}),
    ...(allowed !== null && !Number.isNaN(allowed) ? { allowed_diff_pct: allowed } : {}),
  };
}

/** 20270128b: how many staged supplier price rows carry agreed price terms (the import says what became of them). */
export function agreedRowCount(rows) {
  return (rows || []).filter((r) => r && r.kind === 'supplier_item' && r.data
    && ((r.data.agreed_until !== undefined && r.data.agreed_until !== null && r.data.agreed_until !== '')
      || (r.data.allowed_diff_pct !== undefined && r.data.allowed_diff_pct !== null && r.data.allowed_diff_pct !== ''))).length;
}

function parData(r, problems) {
  return {
    item: str(r.item), item_sku: str(r.item_sku), site: str(r.site),
    par_level: amount(r, 'par_level', problems, 'par', 'number'),
    reorder_point: amount(r, 'reorder_point', problems, 'par', 'number'),
    min_level: amount(r, 'min_level', problems, 'par', 'number'),
  };
}

// 5.12.100: one unit bridge: both amounts as numbers, both units as our codes (a unit ServOS does not know
// goes as typed, so the database says so in its own words).
function bridgeData(r, problems, cur = null) {
  const qty = (f, label) => {
    const v = numberOf(r[f]);
    if (v === null || !Number.isFinite(v) || v <= 0) { say(problems, r._row, 'bridge', `"${r[f] ?? ''}" is not an amount above 0 (${label}).`); return null; }
    return v;
  };
  const unit = (f) => unitOf(r[f], cur) || str(r[f]);
  return {
    item: str(r.item), item_sku: str(r.item_sku),
    from_qty: qty('from_qty', 'This much'), from_unit: unit('from_unit'),
    to_qty: qty('to_qty', 'Equals'), to_unit: unit('to_unit'),
  };
}

// One recipe line from one file row: { item, item_sku, qty, unit, usable_pct, order_types }, or null
// when the row has no ingredient (a row that only carries the recipe's own fields).
// 5.12.304 (the owner's rule, 14 Dec 2026): a sale of 1 takes every line over the portions the recipe
// makes. An amount typed for 1 portion (a 'Qty per portion' column, read when the row has no Qty) is
// saved times those portions, so the recipe over its portions is the amount typed: 250 g a portion of a
// 4 portion Lasagne is a 1 kg line, and a sale takes 250 g. portions: recipePortions of the recipe's yield.
// wholeOver: a dish saved as 1 portion on a database that does not divide a sale yet (recipeRows) has each
// whole recipe amount (a 'Qty' column) divided by the portions it makes; 1 leaves it as typed.
function recipeLine(r, problems, cur = null, portions = 1, wholeOver = 1) {
  if (!str(r.ingredient)) return null;
  const perPortion = str(r.qty) == null && str(r.qty_per_portion) != null;
  const typed = perPortion ? r.qty_per_portion : r.qty;
  const n = numberOf(typed);
  if (n === null) say(problems, r._row, 'recipe', `${r.ingredient} has no amount. Left empty.`);
  else if (!Number.isFinite(n) || n < 0) say(problems, r._row, 'recipe', `"${typed}" is not an amount. Left empty.`);
  const ok = n != null && Number.isFinite(n) && n >= 0;
  const qty = !ok ? n
    : perPortion ? (portions !== 1 ? Number((n * portions).toPrecision(12)) : n)
      : (wholeOver !== 1 ? Number((n / wholeOver).toPrecision(12)) : n);
  // a unit ServOS knows becomes its code; anything else goes as typed, so the database can say
  // 'a unit ServOS does not know' or match it to a pack name
  const u = unitOf(r.unit, cur);
  const usable = pctOf(r.usable_pct);
  if (Number.isNaN(usable)) say(problems, r._row, 'recipe', `"${r.usable_pct}" is not a percent from 0 to 100. Left empty.`);
  return {
    item: str(r.ingredient), item_sku: str(r.item_sku),
    qty: qty != null && Number.isFinite(qty) && qty >= 0 ? qty : null,
    unit: u || str(r.unit),
    usable_pct: Number.isNaN(usable) ? null : usable,
    order_types: orderTypesOf(r.order_types),
  };
}

// The recipe's own fields, from the first row of its group that carries each one.
function recipeHead(rows, problems, cur = null) {
  const first = (f) => rows.find((r) => str(r[f]))?.[f] ?? null;
  const firstRow = (f) => rows.find((r) => str(r[f]))?._row ?? rows[0]._row;
  let kind = recipeKindOf(first('kind'));
  let type = foodKindOf(first('type'));
  // a 'Type' column that says Batch or Prep is the kind, not food or drink
  if (type === undefined && kind == null && recipeKindOf(first('type')) !== undefined) { kind = recipeKindOf(first('type')); type = null; }
  if (kind === undefined) { say(problems, firstRow('kind'), 'recipe', `kind "${first('kind')}" is not Dish, Batch or Prep. Read as Dish.`); kind = null; }
  if (type === undefined) { say(problems, firstRow('type'), 'recipe', `type "${first('type')}" is not Food, Drink or Meal deal. Left empty.`); type = null; }
  const y = numberOf(first('yield_qty'));
  if (Number.isNaN(y) || (y != null && y <= 0)) say(problems, firstRow('yield_qty'), 'recipe', `"${first('yield_qty')}" is not a yield. Left empty.`);
  const yu = unitOf(first('yield_unit'), cur);
  // 5.12.206: How (Made here, Made to order, Bought in) of a Prep or Batch recipe at the row's sites
  let how = howOf(first('how'));
  if (how === undefined) { say(problems, firstRow('how'), 'recipe', `how "${first('how')}" is not Made here, Made to order or Bought in. Left empty.`); how = null; }
  if (how && (kind || 'dish') === 'dish') { say(problems, firstRow('how'), 'recipe', 'only a Prep or Batch recipe has a How. Left empty for this dish.'); how = null; }
  return {
    name: str(first('name')),
    kind: kind || 'dish',
    food_kind: type || null,
    yield_qty: y != null && Number.isFinite(y) && y > 0 ? y : null,
    yield_unit: yu || str(first('yield_unit')),
    output_item: str(first('made_item')),
    till_product: str(first('till_product')),
    how: how || null,
  };
}

/**
 * One staged recipe per name: its lines in file order, the contract 1.5 `data` shape, and the sites it names.
 * portionsLive (5.12.304, portionsRule.js): whether the database divides a sale by the portions a recipe
 * makes. A database before 20270129a takes every line once at a sale, so a dish of more than 1 portion
 * is saved there as 1 portion with each amount for 1 portion (an amount per portion as typed, a whole
 * recipe amount over the portions), and the problems list says so. Every sale then takes 1 portion.
 */
function recipeRows(rows, { lookup, problems, rowBase, currency = null, oneSite = null, otherSites = null, portionsLive = true }) {
  const groups = new Map();
  for (const r of rows) {
    const key = low(r.name);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(r);
  }
  const out = [];
  for (const group of groups.values()) {
    const read = recipeHead(group, problems, currency);
    const made = recipePortions(read.yield_qty, read.yield_unit);
    const onePortion = !portionsLive && read.kind === 'dish' && made !== 1;
    const head = onePortion ? { ...read, yield_qty: 1, yield_unit: 'each' } : read;
    if (onePortion) say(problems, group[0]._row, 'recipe', `${read.name} makes ${Number(made.toPrecision(12))} portions. Until a database update runs it is saved as 1 portion, each amount for 1 portion, so every sale takes 1 portion.`);
    const lines = group.map((r) => recipeLine(r, problems, currency, onePortion ? 1 : made, onePortion ? made : 1)).filter(Boolean);
    if (!lines.length) say(problems, group[0]._row, 'recipe', `${head.name} has no ingredient lines.`);
    const names = [...new Set(group.flatMap((r) => String(r.sites ?? '').split(/[;|]+/)).map((x) => x.trim()).filter(Boolean))];
    // one site company: every recipe is for its one site (sites null: the job's one site applies)
    if (oneSite) noteOtherSites([names], oneSite, otherSites);
    const s = oneSite ? { ids: null, unknown: [] } : (names.length ? sitesOf(names, lookup) : { ids: null, unknown: [] });
    if (s.unknown.length) say(problems, group[0]._row, 'recipe', `no site called ${s.unknown.map((n) => `"${n}"`).join(', ')}.`);
    out.push({
      row_no: Math.trunc(Number(rowBase) || 0) + group[0]._row,
      kind: 'recipe',
      data: { ...head, lines, sites: names },
      sites: s.ids,
    });
  }
  return out;
}

/**
 * The rows of one kind as stock_import_stage takes them: [{ row_no, kind, data, sites }].
 *   kind: 'items' (or 'item'), 'suppliers', 'supplier_items', 'pars', 'recipes', 'bridges' (unit bridges, 5.12.100:
 *     data { item, item_sku, from_qty, from_unit, to_qty, to_unit }, never any sites)
 *   rows: the rows of csvRowsFor, mapNory, mapMarketMan or mapFile
 *   siteIdByName: the company's sites (a Map, an object, or a list of { id, name }) for the sites
 *     column ('All', or names split by ';') and the site column of items and suppliers
 *   problems: an optional list the plain words of every value that could not be read are added to
 *     ({ row, kind, words }); the row still stages, with that value left empty, and the database
 *     says whether it can be imported
 *   rowBase: added to each file line (KIND_BLOCK when one file stages several kinds)
 *   currency: the site's (5.12.57): a USD site reads 'gallon', 'pint' and 'fl oz' as the US units,
 *     'qt', 'cup', 'cs' (case) and '#' (pounds) too; any other site reads exactly as before
 * data has the contract shapes (item, supplier, supplier_item, par, recipe). sites is null when the
 * row names none (the job's ticked sites apply), or the ids it names.
 * Recipes (Drop 2): the ingredient lines of one recipe name become ONE staged row with the contract
 * 1.5 shape { name, kind, food_kind, yield_qty, yield_unit, output_item, lines: [{ item, item_sku,
 * qty, unit, usable_pct, order_types }], sites: [names], till_product }; row_no is its first line.
 *
 * oneSite (14 Dec 2026): a ONE SITE company's own site { id, name }. It has no Sites choice, so every
 * row is for that site whatever site the file names (a Nory Location or a MarketMan Buyer name is often
 * not the venue's ServOS name): sites is null on every row (the job's one site applies), a par and a
 * price name the site by its ServOS name (a price is always the price there), and no row says 'no site
 * called'. The names that differ go into otherSites (a Set) for one line on the check screen.
 *   portionsLive (5.12.304): whether the database divides a sale by the portions a recipe makes
 *     (portionsRule.js, read there when not given); see recipeRows
 */
export function toStageRows(kind, rows, { siteIdByName = null, problems = null, rowBase = 0, currency = null, oneSite = null, otherSites = null, agreedLeftOut = null, portionsLive = portionsRuleLive() } = {}) {
  const k = fileKind(kind);
  const stageKind = STAGE_KIND[k];
  if (!stageKind) return [];
  const lookup = siteLookup(siteIdByName);
  const one = oneSite && oneSite.id && str(oneSite.name) ? { id: String(oneSite.id), name: str(oneSite.name) } : null;
  const numbered = (rows || []).map((r, i) => ({ ...r, _row: Number.isFinite(Number(r?._row)) ? Number(r._row) : i + 2 }));
  if (k === 'recipes') return recipeRows(numbered, { lookup, problems, rowBase, currency, oneSite: one, otherSites, portionsLive });
  const out = [];
  numbered.forEach((row) => {
    let data;
    if (k === 'items') data = itemData(row, problems, currency);
    else if (k === 'suppliers') data = supplierData(row, problems);
    else if (k === 'supplier_items') data = supplierItemData(row, problems, currency);
    else if (k === 'bridges') data = bridgeData(row, problems, currency);
    else data = parData(row, problems);
    if (one) {
      // one site company: every row is for its one site, whatever the file calls it
      noteOtherSites([row.sites, row._sites, row.site, data.site], one, otherSites);
      // a par and a price are both the one site's own: every price row names the site (review fix, 14 Dec
      // 2026), so each import lands at the site the same way an invoice price does (its price there), and
      // a later file with no Site column can never be read against the company price the site no longer
      // follows. A new supplier pack is still made at the company price, which the site follows.
      if (k === 'pars' || k === 'supplier_items') data = { ...data, site: one.name };
      // Agreed until and Allowed difference % belong to a supplier with agreed prices (Accept price changes
      // unticked), and no one site screen has that box, so every one site supplier accepts price changes and
      // the database check (20270128b) would refuse the row, pointing at a box the manager cannot find. The
      // terms are left out and counted (stageFile: siteRows.agreedLeftOut); the price itself goes in.
      if (k === 'supplier_items' && ('agreed_until' in data || 'allowed_diff_pct' in data)) {
        const { agreed_until: _u, allowed_diff_pct: _a, ...rest } = data;
        data = rest;
        if (agreedLeftOut) agreedLeftOut.n += 1;
      }
      out.push({ row_no: Math.trunc(Number(rowBase) || 0) + row._row, kind: stageKind, data, sites: null });
      return;
    }
    // where it goes: the sites column, else (items, suppliers) the sites its rows named
    let cell = row.sites;
    if (!str(cell) && (k === 'items' || k === 'suppliers') && Array.isArray(row._sites) && row._sites.length) cell = row._sites;
    else if (!str(cell) && (k === 'items' || k === 'suppliers') && row.site) cell = [row.site];
    const s = sitesOf(cell, lookup);
    if (s.unknown.length) say(problems, row._row, stageKind, `no site called ${s.unknown.map((n) => `"${n}"`).join(', ')}.`);
    if ((k === 'pars' || k === 'supplier_items') && data.site && lookup.size && !lookup.has(data.site.toLowerCase()) && ![...lookup.values()].includes(data.site)) {
      say(problems, row._row, stageKind, `no site called "${data.site}".`);
    }
    out.push({ row_no: Math.trunc(Number(rowBase) || 0) + row._row, kind: stageKind, data, sites: s.ids });
  });
  return out;
}

/**
 * A whole file's staged rows (mapFile's answer), every kind in its block: items, then suppliers,
 * supplier items, pars, recipes. Answer { rows, problems, counts: { item: n, ... }, otherSites, siteRows }.
 * oneSite (14 Dec 2026): a one site company's own site { id, name } (toStageRows): every row is staged
 * for it; otherSites lists the site names in the file that are not its ServOS name (empty otherwise);
 * siteRows says which site's pars and prices were used (importOneSite.siteRowsWords):
 * { leftOut, borrowedLeftOut, borrowed: { pars: n, prices: n }, from: [site names] } (dedupe's counts).
 */
export function stageFile(mapped, { siteIdByName = null, currency = null, oneSite = null, portionsLive = portionsRuleLive() } = {}) {
  const problems = [];
  const rows = [];
  const counts = {};
  const others = new Set();
  const siteRows = { leftOut: 0, borrowedLeftOut: 0, borrowed: { pars: 0, prices: 0 }, from: [], agreedLeftOut: 0 };
  const agreed = { n: 0 };   // one site: price rows whose agreed terms were left out (toStageRows)
  for (const k of ['items', 'suppliers', 'supplier_items', 'pars', 'recipes', 'bridges']) {
    const part = mapped?.kinds?.[k];
    if (!part || !part.rows?.length) continue;
    const staged = toStageRows(k, part.rows, { siteIdByName, problems, rowBase: KIND_BLOCK[STAGE_KIND[k]], currency, oneSite, otherSites: others, agreedLeftOut: agreed, portionsLive });
    counts[STAGE_KIND[k]] = staged.length;
    rows.push(...staged);
    if (oneSite && (k === 'pars' || k === 'supplier_items')) {
      siteRows.leftOut += Number(part.leftOut) || 0;
      siteRows.borrowedLeftOut += Number(part.borrowedLeftOut) || 0;
      const b = Array.isArray(part.borrowed) ? part.borrowed : [];
      siteRows.borrowed[k === 'pars' ? 'pars' : 'prices'] += b.length;
      for (const n of b) if (n && !siteRows.from.some((x) => low(x) === low(n))) siteRows.from.push(n);
    }
  }
  siteRows.agreedLeftOut = agreed.n;
  return { rows, problems, counts, otherSites: [...others], siteRows };
}
