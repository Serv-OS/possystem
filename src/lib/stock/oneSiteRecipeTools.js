/**
 * stock/oneSiteRecipeTools.js: the rules behind the extra tools on the one site Recipes screen
 * (5.12.304, owner's rule 14 Dec 2026: no feature only for many sites).
 *
 * A one site company sees RecipesSite (Dishes, Prep). It used to miss tools the company recipe page
 * has. They are now added to that screen by reusing the company components, which read and write
 * through the same company recipe the screen already saves to (stock_save_recipe). These are the
 * pure rules of that wiring:
 *
 *   shelfLifeInput(text)         the Shelf life (days) box of a batch or prep recipe
 *   usablePctInput(v)            the Usable % box of a line
 *   withUsableDefaults(draft)    a draft with blank Usable % read as 100, for costing only
 *   unusablePctLine(draft)       the first line whose Usable % cannot be saved, or null
 *   toolsFor(draft, detail)      which tools show for a saved recipe
 *   detailKeyOf(draft)           the id the company read of the open recipe asks for (the site recipe's own)
 *   readRecipeTools(api, key)    the company read of a saved recipe, joined to its company when it has none
 *   toolsWaitWords(state, why)   the words under a saved recipe while its tools are not shown
 *   oneSiteToolsCompany(...)     the company Recipe missing and Swap work in, and whether the company tools show
 *   draftIsSaved(draft, saved)   true when the draft says what the saved recipe says
 *   linkableProducts(...)        the POS products a copy of a dish may be sold as
 *   cloneSites(siteId, menuId)   the one site list a Clone sends
 *   unlinkedDishes(recipes)      dish recipes with no POS product (copies and sizes start here)
 *   portionsShown(draft)         the Portions box of a dish (its Yield as the portions a sale divides by)
 *   portionsInput(v)             what the Portions box may save
 *   costingDraft(draft, live)    a draft fit to cost while a person types (blank Usable % 100, blank portions 1;
 *                                1 portion while the database does not divide a sale by the portions)
 *   siteLineCost(line, comp, ctx) the '= cost' beside a line: over its Usable %, as the plate adds it
 *   allPortionsLabel(portions)   the stat beside Plate cost when a dish makes more than 1 portion
 *   keepOpen(draft)              what a reload keeps open after a tool changes saved recipes
 *   afterRecipesRead(...)        what the screen does when its read of the recipes failed (closes, saving waits)
 *   holdsUnsavedChanges(...)     true when the open recipe holds changes that are not saved
 *   SWAP_WAITS                   the words when Swap waits for a save
 *   sizesNoteWords(kind)         the words of the one site Make sizes box
 *   sizesDoneWords(n, kind)      the toast after Make sizes on one site
 *   cloneProblemWords(detail, name) why a recipe cannot be copied as it is, in words
 *   cloneMadeItemWords(madeName) the Clone box of a prep or batch: the copy makes the same made item
 *   madeItemSharedWords(...)     the line under a prep's made item when another recipe here makes it too
 *   sellsAsHint(count)           the words under a Sells as picker (the POS products with no recipe)
 */

import { cloneFields, editorLinesOf, toCompanyLines, recipeFields, detailsDraft, sizesMadeWords } from './recipeRules.js';
import { recipePortions, componentUnitCost } from './costing.js';
import { portionsRuleLive } from './portionsRule.js';
import { toBase } from './uom.js';
import { isNotFoundRefusal } from './saveRules.js';
import { scopeFromRpc, oneSiteScope } from './siteScope.js';

const text = (v) => (v == null ? '' : String(v).trim());

/** The Shelf life box: blank is no limit (null); else a whole number of days, 0 or more. */
export function shelfLifeInput(v) {
  const t = text(v);
  if (t === '') return { value: null, error: null };
  const n = Number(t);
  if (!Number.isInteger(n) || n < 0) return { value: null, error: 'Shelf life is a whole number of days.' };
  return { value: n, error: null };
}

/** The Usable % of a line: blank is 100; else a number above 0 up to 100. */
export function usablePctInput(v) {
  const t = text(v);
  if (t === '') return { value: 100, error: null };
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0 || n > 100) return { value: null, error: 'Usable % is a number above 0, up to 100.' };
  return { value: n, error: null };
}

/** A draft whose blank Usable % read as 100, so the live cost never throws while a person types. */
export function withUsableDefaults(draft) {
  if (!draft) return draft;
  return { ...draft, lines: (draft.lines || []).map((l) => (l && text(l.usablePct) === '' ? { ...l, usablePct: 100 } : l)) };
}

/**
 * 5.12.304 (the owner's rule, 14 Dec 2026): a dish's Yield is how many portions it makes, and a sale of 1
 * takes each amount divided by it. The Portions box shows the typed value while the yield is in each (or
 * no unit); an old dish saved in another unit shows the portions a sale divides by (2 dozen: 24, 4 kg: 1).
 */
export function portionsShown(draft) {
  const u = text(draft?.yieldUnit).toLowerCase();
  if (u === '' || u === 'each') return draft?.yieldQty == null ? '1' : String(draft.yieldQty);
  return String(recipePortions(draft?.yieldQty, draft?.yieldUnit));
}

/** The Portions box: a number above 0 (blank is not a number of portions). */
export function portionsInput(v) {
  const t = text(v);
  const n = t === '' ? NaN : Number(t);
  if (!Number.isFinite(n) || n <= 0) return { value: null, error: 'Portions is a number above 0.' };
  return { value: n, error: null };
}

/**
 * A draft fit to cost while a person types: blank Usable % read as 100, and a dish's blank or 0 portions
 * as 1. live (portionsRule.js): on a database that does not divide a sale by the portions yet, a sale
 * takes every line once, so a dish costs as 1 portion there (its plate is the whole recipe).
 */
export function costingDraft(draft, live = portionsRuleLive()) {
  const d = withUsableDefaults(draft);
  if (!d || (d.recipeType || 'MENU') !== 'MENU') return d;
  if (live && !portionsInput(d.yieldQty).error) return d;
  return { ...d, yieldQty: 1, yieldUnit: 'each' };
}

/** 5.12.304: the stat beside Plate cost when a dish makes more than 1 portion: 'Cost of all 4 portions'. */
export function allPortionsLabel(portions) {
  const p = Math.round(Number(portions) * 1000) / 1000;
  return `Cost of all ${p} portions`;
}

/**
 * The '= cost' beside a line of the one site recipe screen: its amount in the item's base unit over its
 * Usable % (blank is 100), times the item's unit cost. It is the very sum computeRecipe adds into the
 * plate, so the lines add up to the recipe total (1 kg of pasta at 4.00 a kg, 80% usable: 5.00).
 * null when the Usable % is not above 0 (unusablePctLine says why). Throws, as computeRecipe does, when
 * the unit cannot be read or the item has no cost (the screen shows 'unit?').
 */
export function siteLineCost(line, comp, ctx) {
  const usable = text(line?.usablePct) === '' ? 100 : Number(line.usablePct);
  if (!(usable > 0)) return null;
  return (toBase(Number(line.qty), line.unit, comp) / (usable / 100)) * componentUnitCost(line.componentItemId, ctx);
}

/** The first line (with an amount) whose Usable % cannot be saved: { index, error }, or null. */
export function unusablePctLine(draft) {
  const lines = draft?.lines || [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l || !(Number(l.qty) > 0)) continue;
    const r = usablePctInput(l.usablePct);
    if (r.error) return { index: i, error: r.error };
  }
  return null;
}

/**
 * Which tools show under a saved recipe. detail is the company read (stock_recipe_detail), null while
 * it loads or when the recipe has no company record.
 *   options  the option rules (a dish only)
 *   sizes    Make sizes, clone  any saved recipe
 *   card, changes  any saved recipe
 *   shelf    the Shelf life box (a batch or prep recipe only)
 * 5.12.304: the company read is what counts, not the site row's company_ref: the read is asked by the
 * site recipe's own id and finds the company record through its link at the site (detailKeyOf), as
 * every company save does. A site row whose company_ref was never stamped still gets its tools.
 */
export function toolsFor(draft, detail) {
  const saved = !!draft?.id && !!detail?.recipe?.id;
  const dish = (draft?.recipeType || 'MENU') === 'MENU';
  return { saved, options: saved && dish, sizes: saved, clone: saved, card: saved, changes: saved, shelf: !dish };
}

/**
 * The id the company read of the open recipe asks for: the site recipe's own id (stock_recipe_detail and
 * stock_recipe_join_company take a site recipe id and find its company record through its link row, the
 * one rule every company save keeps). null for a recipe that is not saved yet.
 */
export function detailKeyOf(draft) {
  return draft?.id ? String(draft.id) : null;
}

/**
 * The company read of a saved recipe, with its one join to its company (5.12.304). api: stockApi
 * (recipeDetail and joinRecipeToCompany, each answering { data, error, needsUpdate } and never
 * throwing). key: detailKeyOf(draft). joins: a Map the screen keeps for its visit, site recipe id to
 * the join's answer (a promise): a recipe is joined at most once, and a read that comes while its join
 * is on its way waits for that join instead of asking a second time.
 * Only 'That record was not found' (a recipe with no company record yet) asks for the join; a read that
 * failed for any other reason never does.
 * Answer: { data, failed, why, joined }:
 *   read fine                    { data: the read, failed: false }
 *   'not found', joined, read    the read after the join (its company record now exists)
 *   the join refused             { failed: true, why: the database's words }
 *   the join never answered      { failed: true, why: null } (asked again on the next read)
 *   no join on this database     { failed: true, why: 'update' } (before 20270129c)
 *   any other failed read        { failed: true, why: null }
 */
export async function readRecipeTools(api, key, { joins = null } = {}) {
  let r = await api.recipeDetail(key);
  let joined = false;
  if (r?.error && isNotFoundRefusal(r.error)) {
    let ask = joins ? joins.get(key) : null;
    if (!ask) {
      joined = true;
      ask = Promise.resolve().then(() => api.joinRecipeToCompany(key, 'produce')).catch((e) => ({ data: null, error: e }));
      if (joins) joins.set(key, ask);
    }
    const j = await ask;
    if (j?.error) {
      if (j.needsUpdate) return { data: null, failed: true, why: 'update', joined };
      // the database's own words (a refusal comes with its code); a join that never reached the database
      // (the network) says nothing of its own, and is asked again on the next read
      const said = j.error.code ? text(j.error.message) : '';
      if (!said && joins && joins.get(key) === ask) joins.delete(key);
      return { data: null, failed: true, why: said || null, joined };
    }
    r = await api.recipeDetail(key);
  }
  if (r?.error || !r?.data?.recipe) return { data: null, failed: true, why: null, joined };
  return { data: r.data, failed: false, why: null, joined };
}

/** The words of a recipe whose company record a join could not make, after the database's own words. */
export const TOOLS_UNAVAILABLE = 'The recipe tools are not available for this recipe right now. Reload the page to try again.';
/** The words while the database has no join yet (before 20270129c) for a recipe with no company record. */
export const TOOLS_NEED_UPDATE = 'This recipe needs a database update before its recipe tools show. Ask ServOS to run it.';

/**
 * The words under a saved recipe while its tools are not shown. state: 'loading' (the read, or the join,
 * is on its way) | 'error'. why: null (the read failed: try again) | 'update' (the database has no join
 * yet) | the database's own words when the join refused (such as 'Not allowed: this screen cannot change
 * recipes.' or 'This site is in no company yet ...').
 */
export function toolsWaitWords(state, why = null) {
  if (state === 'loading') return 'Loading the recipe tools…';
  if (why === 'update') return TOOLS_NEED_UPDATE;
  const said = text(why);
  return said ? `The recipe tools are not available for this recipe. ${said}` : TOOLS_UNAVAILABLE;
}

/**
 * The company the one site screen's company tools work in (Recipe missing, Swap an ingredient), and
 * whether the company tools show at all (Options, Make sizes, Clone, the card, the changes, Shelf life).
 * scope: the stock scope (useStockScope). check: stock_site_scope asked again by this screen for its own
 * site (stockApi.siteScope: { data, error }), only when the scope was not read; null while it is on its way.
 *   the scope was read             its company (null for a venue in no company); the tools show
 *   not read, check on its way     no company yet; the tools wait ('checking')
 *   not read, check says one site  that company; the tools show
 *   not read, check says many sites, or the check failed too: no company and no tools ('none'). A scope
 *       that was not read falls back to the one site screen, never to a wider view (siteScopeLoad.js), and
 *       a site manager at a many site company would only meet 'Not allowed: this is set by head office.'
 *       Reloading the page reads the scope again; a many site company then gets the company recipe page.
 * Answer: { orgId, tools: 'ready' | 'checking' | 'none' }.
 */
export function oneSiteToolsCompany({ scope = null, check = null, siteId = null } = {}) {
  if (scope && !scope.failed) return { orgId: text(scope.orgId) || null, tools: 'ready' };
  if (!check) return { orgId: null, tools: 'checking' };
  const read = check.error ? oneSiteScope(siteId) : scopeFromRpc(check.data, siteId);
  if (!read.failed && read.multi === false && text(read.orgId)) return { orgId: text(read.orgId), tools: 'ready' };
  return { orgId: null, tools: 'none' };
}

const lineKey = (l) => [l.componentItemId, Number(l.qty) || 0, l.unit || '', text(l.usablePct) === '' ? 100 : Number(l.usablePct),
  Array.isArray(l.orderTypes) && l.orderTypes.length ? [...l.orderTypes].sort().join('|') : '', l.note || ''].join('~');

/**
 * True when the draft says what the saved recipe (a fetchRecipes row) says. Make sizes and Clone read
 * the SAVED lines, so they wait for a save instead of copying something older than the screen.
 * savedShelf: the Shelf life the company record holds, as text ('' for none); null when not read.
 */
export function draftIsSaved(draft, saved, savedShelf = null) {
  if (!draft || !saved) return false;
  const same = (a, b) => String(a ?? '') === String(b ?? '');
  const head = same(draft.name, saved.name) && same(draft.yieldQty, saved.yieldQty) && same(draft.yieldUnit, saved.yieldUnit)
    && same(draft.wastagePct, saved.wastagePct) && same(draft.gpTargetPct, saved.gpTargetPct) && same(draft.method, saved.method)
    && same(draft.outputItemId, saved.outputItemId) && same(draft.menuItemId, saved.menuItemId);
  if (!head) return false;
  if (draft.shelfLifeDays !== undefined && savedShelf != null && !same(text(draft.shelfLifeDays), savedShelf)) return false;
  const a = (draft.lines || []).filter((l) => Number(l.qty) > 0).map(lineKey);
  const b = (saved.lines || []).filter((l) => Number(l.qty) > 0).map(lineKey);
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

/**
 * What a reload keeps open after a tool changed saved recipes (Swap, Make sizes, Save): the open dish
 * by its POS product, else the open recipe by its id; undefined when nothing saved is open. The reload
 * then puts the saved recipe on screen, so the screen never holds lines older than the database (a
 * Save of those would put a swapped ingredient back).
 */
export function keepOpen(draft) {
  if (!draft) return undefined;
  if ((draft.recipeType || 'MENU') === 'MENU' && draft.menuItemId) return { menuItemId: String(draft.menuItemId) };
  return draft.id ? { recipeId: draft.id } : undefined;
}

/** The toast when the recipes could not be read again after a change: the open recipe is closed. */
export const RECIPE_CLOSED_NOT_READ = 'The recipes could not be read again, so the open recipe is closed. Check the connection, then press Try again.';
/** The line while the screen's last read of the recipes failed: saving waits. */
export const RECIPES_NOT_READ = 'The recipes could not be read, so saving waits. Check the connection, then press Try again.';

/**
 * What the screen does after it read the recipes (5.12.304 review). failed: the read of the recipes failed
 * (fetchRecipes answers { data: [], error }). keep: what the reload was asked to keep open (keepOpen), given
 * when a tool or a Save just changed saved recipes.
 *   the read worked   nothing more: the lists are the database's
 *   the read failed   the lists stay as they were (never an empty list, which would show every dish as
 *                     having no recipe), saving waits until a read works, and when a tool just changed
 *                     saved recipes the open recipe is closed: it may hold lines older than the database,
 *                     and a Save of those would put a swapped ingredient back.
 * Answer: { closeDraft, saveWaits, toast }.
 */
export function afterRecipesRead({ keep = undefined, failed = false } = {}) {
  if (!failed) return { closeDraft: false, saveWaits: false, toast: null };
  return { closeDraft: !!keep, saveWaits: true, toast: keep ? RECIPE_CLOSED_NOT_READ : RECIPES_NOT_READ };
}

/**
 * True when the open recipe is saved and the screen holds changes to it that are not saved yet. A new
 * recipe (no id) is never touched by a tool that changes saved recipes, so it does not count.
 */
export function holdsUnsavedChanges(draft, saved, savedShelf = null) {
  if (!draft?.id) return false;
  return !draftIsSaved(draft, saved, savedShelf);
}

/** The words when Swap an ingredient waits: it changes saved recipes, and the open one holds changes. */
export const SWAP_WAITS = 'Save this recipe first, or pick another. Swap an ingredient changes saved recipes, and this one has changes that are not saved.';

/**
 * The words of the Make sizes box on the one site screen. A one site company has no Sites tab: a dish
 * size is sold as a POS product picked under Recipes with no POS product yet; a prep or batch size
 * needs the made item it produces, picked under Prep.
 */
export function sizesNoteWords(kind) {
  return (kind || 'dish') === 'dish'
    ? 'Each size becomes its own recipe with every amount scaled by its factor. Pick the POS product each one sells as under Recipes with no POS product yet.'
    : 'Each size becomes its own prep recipe with every amount scaled by its factor. Then open each one under Prep, pick the made item it produces and save it.';
}

/** The toast after Make sizes on the one site screen: where each size waits and what it needs. */
export function sizesDoneWords(n, kind) {
  return (kind || 'dish') === 'dish'
    ? `${sizesMadeWords(n)} Each waits under Recipes with no POS product yet.`
    : `${sizesMadeWords(n)} Open each one under Prep, pick the made item it produces and save it.`;
}

/**
 * Why a recipe cannot be copied as it is, in words; null when it can. The same check cloneFields makes
 * (the Details rules on a copy named name), so the words say exactly what stops the copy: most often a
 * prep or batch (a size made on one site) that has no made item yet.
 */
export function cloneProblemWords(detail, name = '') {
  const r = detail?.recipe;
  if (!r) return 'This recipe is not read yet. Reload the page and try again.';
  const d = detailsDraft(r);
  d.name = String(name ?? '').trim() || `${r.name || 'Recipe'} (copy)`;
  d.msm_product_id = null;
  const { error } = recipeFields(d);
  if (!error) return null;
  if ((r.kind || 'dish') !== 'dish' && !r.output_item_id) return 'This recipe makes no item yet. Pick the made item it produces and save it, then clone it.';
  return `This recipe cannot be copied yet. ${error}`;
}

/** Dish recipes with no POS product yet (a copy or a size starts here), by name. */
export function unlinkedDishes(recipes) {
  return (recipes || []).filter((r) => r && r.recipeType === 'MENU' && !r.menuItemId && !r.archivedAt)
    .sort((x, y) => String(x.name || '').localeCompare(String(y.name || '')));
}

/**
 * The POS products a copy of a dish may be sold as: the ones with no recipe yet. A product that has a
 * recipe is left out on purpose: linking it would take it off the recipe it has.
 * products: [{ m, label, recipe }] (RecipesSite's dishProducts).
 */
export function linkableProducts(products) {
  return (products || []).filter((x) => x && x.m && !x.recipe).map((x) => ({ id: String(x.m.id), label: x.label }));
}

/** The one site list a Clone sends: the site switched on, with the POS product when one was picked. */
export function cloneSites(siteId, menuItemId = null) {
  return siteId ? [{ location_id: siteId, on: true, menu_item_id: menuItemId ? String(menuItemId) : null }] : [];
}

/**
 * What Clone sends to stock_save_recipe (through stockApi.saveRecipe): the copy's fields, every saved
 * line in the company form, and the one site switched on (with the POS product for a dish). null when
 * the recipe cannot be copied as it is.
 */
export function cloneRequest(detail, name, siteId, menuItemId = null) {
  const fields = cloneFields(detail, name);
  if (!fields || !siteId) return null;
  const dish = (detail?.recipe?.kind || 'dish') === 'dish';
  return { recipe: { ...fields, location_id: siteId }, lines: toCompanyLines(editorLinesOf(detail?.lines)), sites: cloneSites(siteId, dish ? menuItemId : null), version: null, section: 'produce' };
}

/**
 * The Clone toast, by the kind of recipe copied (5.12.304 review).
 *   a dish     where the copy is: sold as the POS product picked, else under Recipes with no POS product yet
 *   a prep or batch   the copy is under Prep, and it makes the same made item as the recipe it copies, so
 *              the prep plan (which asks for the whole need of a made item for each recipe that makes it)
 *              would ask for that item twice until the copy makes another one
 * opts: { kind: 'dish' | 'prep' | 'batch', madeName: the made item's name }.
 */
export function cloneDoneWords(name, soldAs, { kind = 'dish', madeName = '' } = {}) {
  if ((kind || 'dish') !== 'dish') {
    const m = text(madeName) || 'the same made item';
    return `${name} saved under Prep. It makes ${m} too: pick another made item for it, or the prep plan asks for ${text(madeName) || 'it'} twice.`;
  }
  return soldAs ? `${name} saved. It sells as ${soldAs}.` : `${name} saved. It waits under Recipes with no POS product yet.`;
}

/**
 * The words in the Clone box of a prep or batch, before the copy is made: it makes the same made item.
 * 'The copy makes Bolognese too. Once it is saved, pick another made item for it under Prep, or the
 * prep plan asks for Bolognese twice.'
 */
export function cloneMadeItemWords(madeName = '') {
  const m = text(madeName);
  return m
    ? `The copy makes ${m} too. Once it is saved, pick another made item for it under Prep, or the prep plan asks for ${m} twice.`
    : 'The copy makes the same made item too. Once it is saved, pick another made item for it under Prep, or the prep plan asks for it twice.';
}

/**
 * The line under a prep or batch's made item when other live recipes at this site make the same item
 * (a copy, or a pick by hand): the prep plan asks for the whole need of a made item for each recipe that
 * makes it, so it would ask for it twice. null when no other recipe makes it.
 * draft: the open recipe (outputItemId, id); recipes: the site's recipes (fetchRecipes rows);
 * itemName(id): the made item's name.
 * 'Another recipe here, Bolognese, makes Bolognese too, so the prep plan asks for Bolognese twice. Pick
 * another made item, or remove the recipe you do not use.'
 */
export function madeItemSharedWords(draft, recipes, itemName = () => '') {
  if (!draft || (draft.recipeType || 'MENU') === 'MENU' || !draft.outputItemId) return null;
  const others = (recipes || []).filter((r) => r && r.id !== draft.id && !r.archivedAt && (r.recipeType || 'MENU') !== 'MENU'
    && String(r.outputItemId || '') === String(draft.outputItemId));
  if (!others.length) return null;
  const made = text(itemName(draft.outputItemId)) || 'this item';
  const who = others.length === 1
    ? `Another recipe here, ${text(others[0].name) || 'with no name'}, makes ${made} too`
    : `${others.length} other recipes here make ${made} too`;
  const times = others.length === 1 ? 'twice' : `${others.length + 1} times`;
  return `${who}, so the prep plan asks for ${made} ${times}. Pick another made item, or remove the recipe you do not use.`;
}

/** The words when no POS product is free to pick (every one has a recipe). */
export const NO_FREE_PRODUCTS = 'Every POS product has a recipe. Add the product in Menu manager first, then pick it here.';

/**
 * The words under a Sells as picker (the POS products with no recipe yet, linkableProducts). count: how
 * many it lists. clone: the Clone box, where the picker may be left empty.
 *   none listed   why the list is empty and what to do (add the product in Menu manager first)
 *   some listed   which products are listed, so a manager looking for a new size knows where to add it
 */
export function sellsAsHint(count, { clone = false } = {}) {
  const some = Number(count) > 0;
  if (clone) {
    return some
      ? 'A POS product with no recipe yet. You can leave this empty and pick it later.'
      : 'Every POS product has a recipe, so the copy waits under Recipes with no POS product yet. Add the product in Menu manager first, then pick it there.';
  }
  return some
    ? 'Only POS products with no recipe yet are listed. A new product, such as a Large size, is added in Menu manager first.'
    : NO_FREE_PRODUCTS;
}
