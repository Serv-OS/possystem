/**
 * stock/importOneSite.js (14 Dec 2026, owner's rule: no feature only for many sites).
 *
 * The rules Import follows for a ONE SITE company (Inventory > Stock items > Import, OneSiteStockItems.jsx
 * and ImportModal.jsx). Pure: no React, no Supabase, so node --test drives it
 * (oneSiteImportAndPurchasing.test.js).
 *
 *  1. importKindsFor(can): what this login may import. A file can hold stock items, pars and unit
 *     bridges (the Inventory section), suppliers and prices (Purchasing) and recipes (Produce). The
 *     import writes each kind the way its own screen does, so each needs that screen's section: a login
 *     with Inventory alone imports the items and pars and the rest of the file is left out, in words
 *     (leftOutWords). A many sites company is not asked here (its Import is for Stock control 'all').
 *
 *  2. linkDishes(rows, products): a one site company sees a dish recipe on Produce > Recipes only when
 *     it is linked to one of its POS products (RecipesSite lists Dishes from the POS products), and only
 *     a linked dish takes stock off when it sells. So every dish recipe row is linked before it goes
 *     up: to the product its POS item names (by id or name), else to the product with the dish's own
 *     name. The row then names that product's id, so the database links that exact product. A size
 *     (a child product, made with '+ Add size') is found by the name Produce > Recipes shows for it,
 *     'Margherita Large' (the parent's name and its own, as RecipesSite label() writes it), as well as by
 *     its own name when that is the only one. A dish that matches no product, or more than one, cannot
 *     go in: it is a blocker the check screen shows, and Import waits until the file is put right. Its
 *     words always name a way out a person can see on screen (never a product id). Batch and Prep recipes are not touched (they show
 *     under Prep). A product holds one recipe, so a dish linked to a product that has a recipe of
 *     another name now takes its place: that is said on the check screen (replaces), never silent.
 */

import { fileRowOf } from './importMappers.js';

const low = (v) => String(v ?? '').trim().toLowerCase();
const str = (v) => { const t = String(v ?? '').trim(); return t === '' ? null : t; };

/** The Back Office section each kind of import row needs (the section of the screen that changes it). */
export const IMPORT_KIND_SECTION = Object.freeze({
  items: 'inventory',
  pars: 'inventory',
  bridges: 'inventory',
  suppliers: 'purchasing',
  supplier_items: 'purchasing',
  recipes: 'produce',
});

const SECTION_WORDS = Object.freeze({ purchasing: 'Purchasing', produce: 'Produce', inventory: 'Inventory' });
const KIND_WORDS = Object.freeze({
  items: 'stock items', pars: 'pars', bridges: 'unit bridges', suppliers: 'suppliers', supplier_items: 'prices', recipes: 'recipes',
});

/** The file kinds (importMappers keys) this login may import; can(section) answers the section rule. */
export function importKindsFor(can) {
  return Object.keys(IMPORT_KIND_SECTION).filter((k) => {
    try { return !!can?.(IMPORT_KIND_SECTION[k]); } catch { return false; }
  });
}

const listWords = (list) => (list.length <= 1 ? list[0] || '' : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

/**
 * The line that says what was left out of the file and why:
 * ['recipes'] -> 'Left out: the recipes in this file. Changing them needs the Produce section.'
 */
export function leftOutWords(kinds) {
  const keys = [...new Set((kinds || []).filter((k) => IMPORT_KIND_SECTION[k]))];
  if (!keys.length) return '';
  const what = listWords(keys.map((k) => KIND_WORDS[k]));
  const sections = [...new Set(keys.map((k) => SECTION_WORDS[IMPORT_KIND_SECTION[k]]))];
  return `Left out: the ${what} in this file. Changing them needs the ${listWords(sections)} section${sections.length === 1 ? '' : 's'}.`;
}

/**
 * The name Produce > Recipes shows for a POS product (RecipesSite menuMeta.label, the same rule): a size
 * (a child, parentId set) is its parent's name and its own ('Margherita' + 'Large' = 'Margherita Large'),
 * unless its own name already starts with the parent's name ('Pizza Small' stays 'Pizza Small').
 * byId: Map of product id to product.
 */
export function recipesName(m, byId) {
  if (!m?.parentId) return String(m?.name || '');
  const p = byId?.get(String(m.parentId));
  if (!p) return String(m.name || '');
  const n = String(m.name || '').trim();
  return n.toLowerCase().startsWith(String(p.name || '').toLowerCase()) ? n : `${p.name} ${n}`.trim();
}

/**
 * Link each dish recipe row to one POS product of the one site.
 *   rows: staged rows (importMappers.stageFile), any kinds; only kind 'recipe' with data.kind 'dish' (or
 *     no kind: a recipe with no kind is a dish) is looked at.
 *   products: the site's POS products (the store's menuItems shape: { id, name, archived, parentId }).
 *     Archived products and variant parents (never sold on their own) are not linked to. A size is found
 *     by the name Recipes shows for it (recipesName) and by its own name.
 *   current: the recipe each product has now (a Map or object of product id to recipe name), so a dish
 *     that would take a product from a recipe of another name is said.
 * Answer { rows, blockers: [{ row, name, words }], linked, replaces: [{ row, name, product, was }] }:
 * rows with data.till_product set to the product's id where one product was found; blockers in file
 * order (row = the line in the file); linked = dishes linked by their own name (the file named no POS
 * item); replaces = dishes that take a product from the recipe it has now.
 */
export function linkDishes(rows, products, { rowOf = (r) => fileRowOf(r?.row_no), current = null } = {}) {
  const now = current instanceof Map ? current : new Map(Object.entries(current || {}));
  const live = (products || []).filter((m) => m && m.id != null && !m.archived);
  const all = new Map(live.map((m) => [String(m.id), m]));
  const parents = new Set(live.filter((m) => m.parentId != null && m.parentId !== '').map((m) => String(m.parentId)));
  const byId = new Map();
  const byName = new Map();      // a name (own or as Recipes shows it) -> Map of product id -> product
  const sizesOf = new Map();     // a parent's name -> the names Recipes shows for its sizes
  const shown = (m) => recipesName(m, all);
  const index = (k, m) => {
    if (!k) return;
    const at = byName.get(k) || new Map();
    at.set(String(m.id), m);
    byName.set(k, at);
  };
  for (const m of live) {
    const id = String(m.id);
    if (parents.has(id)) continue;
    byId.set(id, m);
    index(low(m.name), m);
    index(low(shown(m)), m);
    if (m.parentId != null && m.parentId !== '' && all.has(String(m.parentId))) {
      const pk = low(all.get(String(m.parentId)).name);
      sizesOf.set(pk, [...(sizesOf.get(pk) || []), shown(m)]);
    }
  }
  // the sizes' parents (never linked to): their names, so a dish named after one is told about its sizes
  for (const m of live) if (parents.has(String(m.id)) && !sizesOf.has(low(m.name))) sizesOf.set(low(m.name), []);
  const blockers = [];
  const replaces = [];
  let linked = 0;
  const out = (rows || []).map((r) => {
    if (r?.kind !== 'recipe' || (str(r?.data?.kind) || 'dish') !== 'dish') return r;
    const name = str(r.data?.name) || '';
    const named = str(r.data?.till_product);
    const want = named || name;
    const hits = named && byId.has(named) ? [byId.get(named)] : [...(byName.get(low(want)) || new Map()).values()];
    if (hits.length === 1) {
      if (!named) linked++;
      const was = str(now.get(String(hits[0].id)));
      if (was && low(was) !== low(name)) replaces.push({ row: rowOf(r), name, product: str(shown(hits[0])) || want, was });
      return { ...r, data: { ...r.data, till_product: String(hits[0].id) } };
    }
    let words;
    const sizes = sizesOf.get(low(want));
    if (!hits.length && sizes) {
      const like = sizes[0] || `${want} Large`;
      words = `${want} is sold in sizes on the POS. Make a recipe for each size, named as Produce > Recipes shows it, like ${like}.`;
    } else if (hits.length > 1) {
      // the names Recipes shows for them, once each (any case): all the same means only a rename helps
      const names = [...new Map(hits.map((m) => str(shown(m))).filter(Boolean).map((n) => [low(n), n])).values()];
      const sameShown = names.length < hits.length;
      words = sameShown
        ? `${hits.length} POS products are called ${want}. Rename one of them on the POS, then choose the file again.`
        : `${hits.length} POS products are called ${want}: ${listWords(names.slice(0, 3))}${names.length > 3 ? ` and ${names.length - 3} more` : ''}. Put the name Produce > Recipes shows, like ${names[0]}, in the POS item column.`;
    } else if (named) {
      words = `no POS product is called ${named}. Correct the POS item, or leave it empty to use the dish's own name.`;
    } else {
      words = 'no POS product has this name. Add a POS item column with the product\'s name as it is on your POS. If it is a Prep or Batch recipe, say so in a Kind column.';
    }
    blockers.push({ row: rowOf(r), name, words });
    return r;
  });
  return { rows: out, blockers, linked, replaces };
}

/** One line of a replace: 'Row 4: Margherita replaces Margherita pizza as the recipe of the POS product Margherita.' */
export const replaceWords = (x) => `Row ${x?.row ?? ''}: ${x?.name || ''} replaces ${x?.was || ''} as the recipe of the POS product ${x?.product || ''}.`;

/** One line of a blocker: 'Row 5: Margherita: no POS product has this name. ...' */
export const blockerWords = (b) => `Row ${b?.row ?? ''}: ${b?.name ? `${b.name}: ` : ''}${b?.words || ''}`;

/**
 * The line that says the file names another site, for a one site company:
 * (['Joes Pizza Leeds'], 'Joes Pizza') -> 'The file names a site called "Joes Pizza Leeds". This company has one site, so everything imported goes to Joes Pizza.'
 * Which site's pars and prices were used is siteRowsWords' line.
 */
export function otherSitesWords(names, siteName) {
  const list = [...new Set((names || []).map((n) => String(n ?? '').trim()).filter(Boolean))];
  if (!list.length) return '';
  const here = String(siteName || '').trim() || 'this site';
  const quoted = list.slice(0, 3).map((n) => `"${n}"`);
  const named = list.length === 1
    ? `a site called ${quoted[0]}`
    : `${list.length} sites: ${listWords(list.length > 3 ? [...quoted, `${list.length - 3} more`] : quoted)}`;
  return `The file names ${named}. This company has one site, so everything imported goes to ${here}.`;
}

const countWords = (n, one, many) => `${n} ${n === 1 ? one : many}`;

/**
 * Which site's pars and prices a one site import uses (stageFile's siteRows), in plain words, so a file
 * that covers many locations never hands the venue another location's numbers without saying so:
 *   - the venue's own rows are used and the other sites' rows left out:
 *     'Where the file has a row for Joes Pizza, that row is used. 2 rows for other sites are left out.'
 *   - an item with no row for the venue takes the first site the file names for it:
 *     '1 par and 2 prices have no row for Joes Pizza, so the row of the first site the file names is
 *     used: "Leeds". 3 rows for other sites are left out. Check them after the import.'
 *   - price rows with agreed price terms (Agreed until, Allowed difference %) keep their price, not the terms:
 *     'A company with one site has no supplier with agreed prices, so Agreed until and Allowed
 *     difference % are left out for 2 packs. The prices go in as usual.'
 * Answer [lines] (empty when every row was the venue's, or named no site).
 */
export function siteRowsWords(siteRows, siteName) {
  const here = String(siteName || '').trim() || 'this site';
  const out = [];
  const rowsWords = (n) => `${countWords(n, 'row for another site is', 'rows for other sites are')} left out.`;
  const left = Number(siteRows?.leftOut) || 0;
  if (left > 0) out.push(`Where the file has a row for ${here}, that row is used. ${rowsWords(left)}`);
  const pars = Number(siteRows?.borrowed?.pars) || 0;
  const prices = Number(siteRows?.borrowed?.prices) || 0;
  if (pars + prices) {
    const what = listWords([pars ? countWords(pars, 'par', 'pars') : '', prices ? countWords(prices, 'price', 'prices') : ''].filter(Boolean));
    const from = [...new Set((siteRows?.from || []).map((n) => String(n ?? '').trim()).filter(Boolean))];
    const named = from.length ? `: ${listWords(from.slice(0, 3).map((n) => `"${n}"`).concat(from.length > 3 ? [`${from.length - 3} more`] : []))}` : '';
    const more = Number(siteRows?.borrowedLeftOut) || 0;
    out.push(`${what} ${pars + prices === 1 ? 'has' : 'have'} no row for ${here}, so the row of the first site the file names is used${named}.${more ? ` ${rowsWords(more)}` : ''} Check ${pars + prices === 1 ? 'it' : 'them'} after the import.`);
  }
  // agreed price terms: a one site company has no supplier with agreed prices (no one site screen has the
  // Accept price changes box), so the file's terms are left out and the prices go in (importMappers toStageRows)
  const agreed = Number(siteRows?.agreedLeftOut) || 0;
  if (agreed > 0) out.push(`A company with one site has no supplier with agreed prices, so Agreed until and Allowed difference % are left out for ${countWords(agreed, 'pack', 'packs')}. The prices go in as usual.`);
  return out;
}
