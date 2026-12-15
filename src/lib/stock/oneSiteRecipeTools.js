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
 *   draftIsSaved(draft, saved)   true when the draft says what the saved recipe says
 *   linkableProducts(...)        the POS products a copy of a dish may be sold as
 *   cloneSites(siteId, menuId)   the one site list a Clone sends
 *   unlinkedDishes(recipes)      dish recipes with no POS product (copies and sizes start here)
 *   portionsShown(draft)         the Portions box of a dish (its Yield as the portions a sale divides by)
 *   portionsInput(v)             what the Portions box may save
 *   costingDraft(draft)          a draft fit to cost while a person types (blank Usable % 100, blank portions 1)
 *   siteLineCost(line, comp, ctx) the '= cost' beside a line: over its Usable %, as the plate adds it
 */

import { cloneFields, editorLinesOf, toCompanyLines } from './recipeRules.js';
import { recipePortions, componentUnitCost } from './costing.js';
import { toBase } from './uom.js';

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

/** A draft fit to cost while a person types: blank Usable % read as 100, and a dish's blank or 0 portions as 1. */
export function costingDraft(draft) {
  const d = withUsableDefaults(draft);
  if (!d || (d.recipeType || 'MENU') !== 'MENU' || !portionsInput(d.yieldQty).error) return d;
  return { ...d, yieldQty: 1, yieldUnit: 'each' };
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
 */
export function toolsFor(draft, detail) {
  const saved = !!draft?.id && !!draft?.companyRef && !!detail?.recipe?.id;
  const dish = (draft?.recipeType || 'MENU') === 'MENU';
  return { saved, options: saved && dish, sizes: saved, clone: saved, card: saved, changes: saved, shelf: !dish };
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

/** The Clone toast: a copy that is sold as nothing yet says where to find it. */
export function cloneDoneWords(name, soldAs) {
  return soldAs ? `${name} saved. It sells as ${soldAs}.` : `${name} saved. It waits under Recipes with no POS product yet.`;
}
