/**
 * stock/recipeLiveCost.js: what a recipe costs at one site WHILE a person types (5.12.318). The older one
 * site Recipes screen did this and the company recipe page did not: it read the cost of the saved lines
 * only. Pure (oneSetOfScreens.produce.test.js): no React, no database. The sums are costing.js, the same
 * engine the sale and the reports follow, on the site's own costs (recipes.js buildCostingCtx).
 *
 *   costingLines(lines, siteItemOf)   the editor's company lines as costing lines of the site
 *   liveCosts({ ... })                the plate, GP, every order type, and the cost beside each line
 *   unpricedCount(recipe, ctx)        how many ingredients of a saved recipe have no price
 *   menuNetPrice(item, byId, rates)   a menu item's price with its tax out (what GP is on)
 *   unitCostWords(v, unit, currency)  '£4.25 / kg' under a line
 */

import { computeRecipe, RECIPE_ORDER_TYPES, foodCostPct, gpAmount, gpPct } from './costing.js';
import { costingDraft, siteLineCost, COST_UNREADABLE } from './oneSiteRecipeTools.js';
import { lineToken, kindToType } from './recipeRules.js';
import { resolveTaxRate, netOf } from '../tax.js';
import { currencySymbol } from '../currency.js';

const num = (v) => (v == null || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));

export const NO_PRICE_WORDS = 'No price yet. Add a supplier price on this item.';
export const NEW_HERE_WORDS = 'Costed once you save.';
export const BAD_UNIT_WORDS = 'Unit not understood';

/** '£0.0042 / g': a unit cost needs more places than money shows. '' when there is none. */
export function unitCostWords(v, unit, currency = null) {
  const n = num(v);
  if (n == null) return '';
  return `${currencySymbol(currency)}${n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')} / ${unit || 'each'}`;
}

/**
 * The editor's lines (company items and packs) as costing lines of one site: the site's own item id, and an
 * amount in a pack written in the item's base unit (a company pack and the site's copy share one size).
 * unit null = the pack is not known. siteItemOf(company item id) is null when the item is not at the site yet.
 */
export function costingLines(lines, siteItemOf) {
  return (lines || []).map((l) => {
    const token = lineToken(l);
    let qty = num(l?.qty) ?? 0;
    let unit = token;
    if (token.startsWith('@')) {
      const per = num((l.packs || []).find((p) => p && p.id === token.slice(1))?.qty_in_base);
      unit = per > 0 ? (l.base_unit || 'each') : null;
      qty *= per || 0;
    }
    return {
      key: l?.key, componentItemId: siteItemOf?.(l?.component_item_id) || null, name: l?.name || '', qty, unit,
      usablePct: l?.usable_pct, orderTypes: Array.isArray(l?.order_types) && l.order_types.length ? l.order_types : null,
    };
  });
}

/**
 * recipe: { kind, yield_qty, yield_unit, wastage_pct }. outputSiteItem: the made item's id at the site.
 * view: the order type shown ('all' counts as eat in, as it always has). live: whether a sale divides by the
 * portions on this database (portionsRule.js). Answer:
 *   { error, total, plate, portions, perYield, foodPct, gp, gpPct, left, byType, lines }
 * left: the names of the lines with no cost, so a figure that leaves one out says so. lines: by line key,
 * { cost, words, unitWords }. error: plain words when the yield cannot be read.
 */
export function liveCosts({ recipe = {}, lines = [], outputSiteItem = null, view = 'all', ctx = null, siteItemOf = null, netPrice = null, target = null, live = true, currency = null } = {}) {
  const items = ctx?.itemsById || {};
  const rows = costingLines(lines, siteItemOf);
  const out = { error: null, total: null, plate: null, portions: 1, perYield: null, foodPct: null, gp: null, gpPct: null, left: [], byType: {}, lines: {} };
  const good = [];
  for (const l of rows) {
    const comp = l.componentItemId ? items[l.componentItemId] : null;
    const noPrice = !!comp && comp.kind !== 'MADE' && !(num(comp.currentCost) > 0);
    let cost = null;
    let words = null;
    if (!comp) words = NEW_HERE_WORDS;
    else if (noPrice) words = NO_PRICE_WORDS;
    else {
      try { cost = l.unit ? siteLineCost(l, comp, ctx) : null; if (!l.unit) words = BAD_UNIT_WORDS; } catch { words = BAD_UNIT_WORDS; }
    }
    out.lines[l.key] = { cost, words, unitWords: comp && !noPrice && comp.currentCost != null ? unitCostWords(comp.currentCost, comp.baseUnit, currency) : '' };
    if (words) { if (l.qty > 0) out.left.push(l.name || 'An ingredient'); } else good.push(l);
  }
  if (!good.length) return out;   // nothing to cost yet: never a plate of 0.00 and a GP of 100%
  const dish = (recipe.kind || 'dish') === 'dish';
  const draft = costingDraft({
    recipeType: kindToType(recipe.kind || 'dish'), yieldQty: recipe.yield_qty, yieldUnit: recipe.yield_unit || 'each', wastagePct: num(recipe.wastage_pct) || 0, lines: good,
  }, live);
  const output = (outputSiteItem && items[outputSiteItem]) || { baseUnit: draft.yieldUnit || 'each', itemConversions: [] };
  const costAt = (orderType) => computeRecipe(draft, output, ctx || { itemsById: {} }, new Set(outputSiteItem ? [outputSiteItem] : []), orderType);
  const net = num(netPrice);
  try {
    const c = costAt(dish ? (view === 'all' ? 'dine-in' : view) : null);
    Object.assign(out, { total: c.totalCost, plate: c.plateCost, portions: c.portions, perYield: num(draft.yieldQty) > 0 ? c.totalCost / Number(draft.yieldQty) : null });
    if (net > 0) Object.assign(out, { foodPct: foodCostPct(c.plateCost, net), gp: gpAmount(net, c.plateCost), gpPct: gpPct(net, c.plateCost) });
    if (dish) {
      for (const ot of RECIPE_ORDER_TYPES) {
        const plate = costAt(ot).plateCost;
        const pct = net > 0 ? gpPct(net, plate) : null;
        out.byType[ot] = { cost: plate, gpPct: pct, below: pct != null && num(target) != null && pct < num(target) };
      }
    }
  } catch { out.error = COST_UNREADABLE; }
  return out;
}

/** How many of a site recipe's ingredients have no price yet (its figures leave them out). ctx: buildCostingCtx. */
export function unpricedCount(recipe, ctx) {
  return (recipe?.lines || []).filter((l) => {
    const it = ctx?.itemsById?.[l.componentItemId];
    return it && it.kind !== 'MADE' && !(num(it.currentCost) > 0);
  }).length;
}

/** A menu item's price with its tax out: a size takes its parent's tax rate when it has none of its own. */
export function menuNetPrice(item, byId = null, taxRates = []) {
  if (!item) return null;
  const gross = item.pricing?.base ?? item.price ?? null;
  if (gross == null) return null;
  let taxRateId = item.taxRateId ?? item.tax_rate_id ?? null;
  let taxOverrides = item.taxOverrides ?? item.tax_overrides ?? {};
  const parentId = item.parentId ?? item.parent_id ?? null;
  const parent = !taxRateId && parentId ? (byId instanceof Map ? byId.get(String(parentId)) : byId?.[String(parentId)]) : null;
  if (parent) {
    taxRateId = parent.taxRateId ?? parent.tax_rate_id ?? null;
    if (!Object.keys(taxOverrides || {}).length) taxOverrides = parent.taxOverrides ?? parent.tax_overrides ?? {};
  }
  return netOf(gross, resolveTaxRate({ taxRateId, taxOverrides }, taxRates, 'dine-in'));
}
