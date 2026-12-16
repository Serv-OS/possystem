/**
 * costing.js — the stock costing engine (pack→unit cost, nested recipe roll-up, GP).
 *
 * Costing correctness is paramount, so this module is pure (no I/O, no store, no
 * Supabase) and fully unit-tested (costing.test.js). All money is per BASE UNIT of
 * the item; convert before you cost.
 *
 * Two cost models (kept strictly separate — see README):
 *   • PURCHASED item  → cost comes from invoices/pack history (item.currentCost,
 *                       £ per base unit). Derived from a supplier pack via
 *                       packBaseUnitCost().
 *   • MADE item       → cost is rolled up bottom-up from its recipe; a manual unit
 *                       cost is NEVER trusted for a MADE item.
 *
 * GP is computed against the NET (ex-VAT) selling price, matching the platform's
 * Daily Trading P&L which treats VAT as never-profit.
 */

import { convert } from './conversion.js';
import { toBase } from './uom.js';
import { ALL_UNITS, DIMENSIONS, normUnit } from './units.js';
import { portionsRuleLive } from './portionsRule.js';
import { pickSupplierProduct } from './purchasingRules.js';
import { activeWord, activeUsWords } from '../venueWords.js';   // 5.12.314: UK and US words

/**
 * Canonical order types a recipe line can be scoped to. Matches closed_checks.order_type and the
 * per-menu price-tier dimension. A line with no order_types (null/[]) applies to ALL of them.
 */
export const RECIPE_ORDER_TYPES = ['dine-in', 'takeaway', 'collection', 'delivery', 'drive-thru'];
export const ORDER_TYPE_LABELS = { get 'dine-in'() { return activeUsWords() ? 'Dine in' : 'Dine-in'; }, get takeaway() { return activeWord('Takeaway'); }, get collection() { return activeWord('Collection'); }, delivery: 'Delivery', 'drive-thru': 'Drive thru' };

// Map the various order-type spellings seen across the app onto the 5 canonical recipe types.
// counter/bar collapse to dine-in (they already persist as dine-in on closed_checks); kiosk's
// 'dineIn' / HubRise 'eat_in' also fold to dine-in. Guards against a caller silently under-depleting
// packaging because it passed a non-canonical value. Drive thru: 'drivethru', 'drive_thru',
// 'driveThru' and 'drive-through' all fold to 'drive-thru' (the separators are stripped first).
// MIRRORED in supabase/functions/stock-deplete/index.ts: change both together.
const ORDER_TYPE_ALIASES = { dinein: 'dine-in', eatin: 'dine-in', counter: 'dine-in', bar: 'dine-in', drivethru: 'drive-thru', drivethrough: 'drive-thru' };
export function normaliseOrderType(orderType) {
  if (!orderType) return 'dine-in';
  const lower = String(orderType).trim().toLowerCase();
  return ORDER_TYPE_ALIASES[lower.replace(/[\s_-]/g, '')] || lower;
}

/** True when any line of the recipe is tagged with this (canonical) order type. */
export function recipeNamesOrderType(recipeLines, orderType) {
  if (!Array.isArray(recipeLines)) return false;
  return recipeLines.some(l => Array.isArray(l?.orderTypes) && l.orderTypes.includes(orderType));
}

/**
 * Does a recipe line apply for a given order type?
 *   • untagged line (order_types null/[]) → applies to EVERY order type (shared base recipe)
 *   • tagged line → applies only to the listed types
 * With no order-type context we default to 'dine-in' (the base), so costing/depletion of a
 * legacy or untyped sale never double-counts order-type-specific packaging.
 *
 * Drive thru (16 Sep 2026) is takeaway by another door: a line tagged 'takeaway' also applies
 * to a drive-thru sale, UNLESS some line on the same recipe names 'drive-thru', in which case
 * the recipe has its own drive-thru packaging and only lines tagged 'drive-thru' (or untagged)
 * apply. Pass the recipe's lines as `recipeLines` for that check; with no recipe context (a
 * single line asked on its own) the takeaway line applies. Only the literal 'drive-thru'
 * order type takes this branch; every other type reads exactly its own tag, and a
 * 'drive-thru' tag never reaches a takeaway sale.
 * MIRRORED in supabase/functions/stock-deplete/index.ts: change both together.
 */
export function lineAppliesToOrderType(line, orderType, recipeLines = null) {
  const ot = line?.orderTypes;
  if (!Array.isArray(ot) || ot.length === 0) return true;
  const key = normaliseOrderType(orderType);
  if (ot.includes(key)) return true;
  if (key === 'drive-thru' && ot.includes('takeaway')) return !recipeNamesOrderType(recipeLines, 'drive-thru');
  return false;
}

/**
 * Derive the per-base-unit cost of a purchased item from a supplier pack.
 *
 * Worked example (from the brief): a crate of 24 cans @ £40, base unit "each":
 *   packQty=24, innerQty=1, innerUnit='each', packPrice=40, baseUnit='each'
 *   → baseContent = 24, baseUnitCost = 40 / 24 = £1.6667 per can.
 *
 * Pack-of-packs (1 box = 6 bottles × 0.75 L), base unit "ml":
 *   packQty=6, innerQty=0.75, innerUnit='l', packPrice=27, baseUnit='ml'
 *   → baseContent = convert(4.5, 'l', 'ml') = 4500, baseUnitCost = £0.006 per ml.
 *
 * NEVER store baseUnitCost as the only truth — persist the pack facts and re-derive
 * so a pack-size change recomputes correctly.
 *
 * @returns {{ baseContent:number, baseUnitCost:number }}
 */
export function packBaseUnitCost({ packPrice, packQty = 1, innerQty = 1, innerUnit, baseUnit, itemConversions = [] }) {
  const price = Number(packPrice);
  if (!Number.isFinite(price) || price < 0) throw new Error('packBaseUnitCost: packPrice must be a non-negative number');
  const contentInInner = Number(packQty) * Number(innerQty);
  if (!(contentInInner > 0)) throw new Error('packBaseUnitCost: packQty × innerQty must be > 0');
  const baseContent = (innerUnit && baseUnit && innerUnit !== baseUnit)
    ? convert(contentInInner, innerUnit, baseUnit, { itemConversions })
    : contentInInner;
  if (!(baseContent > 0)) throw new Error('packBaseUnitCost: resolved base content must be > 0');
  return { baseContent, baseUnitCost: price / baseContent };
}

// The moving average rule lives in _shared/stockCosting.js (v5.11.65) so the Manager app's receive
// writes the same cost as Back Office receiving. Re-exported here for every browser caller.
export { movingAverageCost, costAfterReceipt } from '../../../supabase/functions/_shared/stockCosting.js';

/**
 * @typedef {Object} CostingCtx
 * @property {Record<string, any>} itemsById            inventory items keyed by id
 *   each: { id, kind:'PURCHASED'|'MADE', baseUnit, currentCost?, itemConversions? }
 * @property {Record<string, any>} [recipesByOutputItem] MADE-item recipe keyed by output item id
 *   recipe: { outputItemId?, yieldQty, yieldUnit, wastagePct?, lines:[{componentItemId, qty, unit, usablePct?}] }
 * @property {Map<string, number>} [memo]               internal roll-up cache (created if absent)
 */

/**
 * Per-base-unit cost of any inventory item.
 * PURCHASED → item.currentCost. MADE → rolled-up recipe cost ÷ yield.
 * Detects cycles (A→B→A) and throws rather than looping forever; memoises so a
 * single price change recomputes the whole DAG in one pass.
 *
 * @param {string} itemId
 * @param {CostingCtx} ctx
 * @param {Set<string>} [stack] internal recursion guard
 * @returns {number} £ per base unit
 */
export function componentUnitCost(itemId, ctx, stack = new Set()) {
  if (!ctx.memo) ctx.memo = new Map();
  if (ctx.memo.has(itemId)) return ctx.memo.get(itemId);

  const item = ctx.itemsById?.[itemId];
  if (!item) throw new Error(`componentUnitCost: unknown inventory item "${itemId}"`);

  const recipe = ctx.recipesByOutputItem?.[itemId];
  // Treat as purchased when it has no production recipe (even if flagged MADE but
  // not yet costed) — use its stored currentCost.
  if (item.kind !== 'MADE' || !recipe) {
    const c = Number(item.currentCost);
    if (!Number.isFinite(c)) {
      throw new Error(`componentUnitCost: item "${itemId}" has no currentCost and no recipe`);
    }
    ctx.memo.set(itemId, c);
    return c;
  }

  if (stack.has(itemId)) {
    throw new Error(`componentUnitCost: recipe cycle detected at item "${itemId}" (${[...stack, itemId].join(' → ')})`);
  }
  stack.add(itemId);
  const { costPerYieldBase } = computeRecipe(recipe, item, ctx, stack);
  stack.delete(itemId);

  ctx.memo.set(itemId, costPerYieldBase);
  return costPerYieldBase;
}

/**
 * How many portions (or units) a recipe makes: the number one sale divides every recipe line by,
 * and the number the cost per plate is the recipe total over (the owner's rule, 14 Dec 2026:
 * "yield has no relevance to waste, you waste portions not a yield"). Waste is Wastage % and
 * Usable %, never this.
 *   - a yield in 'each', or with no unit, is that many portions (Lasagne, Yield 4: 4 portions)
 *   - a yield in another count unit is that many each (2 dozen: 24)
 *   - a yield in weight or volume (4 kg, 10 l) is not a count of portions, so it divides by 1:
 *     a sale takes every line in full, as before 5.12.304 (the screen asks for a count on a dish)
 *   - no yield, 0 or below: 1
 * MIRRORED in SQL: public.stock_recipe_portions (20270129a_OPS_stock_recipe_yield.sql). Change both together.
 * @returns {number} the portions, always above 0
 */
export function recipePortions(yieldQty, yieldUnit) {
  const q = yieldQty == null || yieldQty === '' ? 1 : Number(yieldQty);
  if (!Number.isFinite(q) || !(q > 0)) return 1;
  const u = normUnit(yieldUnit) || 'each';
  if (u === 'each') return q;
  const def = ALL_UNITS[u];
  if (def && def.dimension === DIMENSIONS.COUNT && def.toCanonical > 0) return q * def.toCanonical;
  return 1;
}

/** True when a yield unit is a count (each, dozen, or none): only then does a yield divide a sale. */
export function isCountYieldUnit(yieldUnit) {
  const u = normUnit(yieldUnit) || 'each';
  return u === 'each' || ALL_UNITS[u]?.dimension === DIMENSIONS.COUNT;
}

/**
 * The portions a sale divides by ON THIS DATABASE (5.12.304): recipePortions once the database does
 * it (20270129a has run, portionsRule.js asks it), else 1, because a database before 20270129a takes
 * every line once at a sale whatever the Yield says. Every plate figure (cost of 1 portion, GP) uses
 * this, so a screen never shows a quarter plate while the sale takes the whole recipe.
 * recipePortions stays the rule itself: what the recipe makes, as its Portions box shows it.
 * live: the rule of the database (portionsRule.js portionsRuleLive), read there when not given.
 * @returns {number} the portions, always above 0
 */
export function salePortions(yieldQty, yieldUnit, live = portionsRuleLive()) {
  return live ? recipePortions(yieldQty, yieldUnit) : 1;
}

/**
 * The cost of one plate (what one sale takes) from a recipe total: the total over the portions a
 * sale divides by (salePortions), and the total itself for 1 portion (so a Yield 1 recipe shows
 * exactly what it did). null in, null out. The SQL twin is the plate of stock_recipe_cost and
 * stock_plate_costs. live: the rule of the database (portionsRule.js), read there when not given.
 */
export function perPortion(total, yieldQty, yieldUnit, live = portionsRuleLive()) {
  if (total == null || total === '') return null;
  const t = Number(total);
  if (!Number.isFinite(t)) return null;
  const p = salePortions(yieldQty, yieldUnit, live);
  return p === 1 ? t : t / p;
}

/**
 * Compute a recipe's total cost and per-yield-unit cost.
 * plateCost (5.12.304) is the cost of what one sale takes: totalCost over salePortions (a dish
 * with Yield 4 portions costs a quarter of its lines a plate, once the database divides a sale by
 * the portions). With 1 portion it is totalCost itself.
 * @param {object} recipe   { yieldQty, yieldUnit, wastagePct?, lines:[...] }
 * @param {object} outputItem the item the recipe produces ({ baseUnit, itemConversions? })
 * @param {CostingCtx} ctx
 * @param {Set<string>} [stack]
 * @returns {{ totalCost:number, yieldBase:number, costPerYieldBase:number, portions:number, plateCost:number }}
 */
export function computeRecipe(recipe, outputItem, ctx, stack = new Set(), orderType = null) {
  if (!ctx.memo) ctx.memo = new Map();
  let total = 0;
  for (const line of recipe.lines || []) {
    // Order-type scoping: skip lines that don't apply to this order type (e.g. a disposable cup
    // tagged takeaway/collection/delivery is excluded from the dine-in plate cost). Untagged lines
    // apply to all. Only the top-level dish recipe is filtered; nested PREP roll-ups pass no order
    // type (their untagged lines always apply), so a prep's cost is order-type-agnostic.
    if (!lineAppliesToOrderType(line, orderType, recipe.lines)) continue;
    const comp = ctx.itemsById?.[line.componentItemId];
    if (!comp) throw new Error(`computeRecipe: line references unknown item "${line.componentItemId}"`);
    const qtyBase = toBase(Number(line.qty), line.unit, comp);
    const usable = (line.usablePct == null ? 100 : Number(line.usablePct)) / 100;
    if (!(usable > 0)) throw new Error(`computeRecipe: usablePct must be > 0 (line "${line.componentItemId}")`);
    const unitCost = componentUnitCost(line.componentItemId, ctx, stack);
    total += (qtyBase / usable) * unitCost;
  }
  total *= 1 + (Number(recipe.wastagePct) || 0) / 100;

  const yieldUnit = recipe.yieldUnit || outputItem.baseUnit;
  const yieldBase = toBase(Number(recipe.yieldQty ?? 1), yieldUnit, outputItem);
  if (!(yieldBase > 0)) throw new Error('computeRecipe: recipe yield must convert to a positive base quantity');
  const portions = salePortions(recipe.yieldQty, recipe.yieldUnit);
  return { totalCost: total, yieldBase, costPerYieldBase: total / yieldBase, portions, plateCost: portions === 1 ? total : total / portions };
}

/**
 * Cost a top-level recipe (a MENU plate or a PREP/BATCH sub-recipe).
 * For a plate, `plateCost` (totalCost over the portions it makes) is the cost GP is on. Output item is resolved
 * from recipe.outputItemId, or recipe.output, or a synthetic 'each' yield.
 *
 * @param {object} recipe
 * @param {CostingCtx} ctx
 * @returns {{ totalCost:number, yieldBase:number, costPerYieldBase:number, portions:number, plateCost:number }}
 */
export function recipeCost(recipe, ctx, orderType = null) {
  if (!ctx.memo) ctx.memo = new Map();
  const outputItem = recipe.outputItemId
    ? ctx.itemsById?.[recipe.outputItemId]
    : (recipe.output || { baseUnit: recipe.yieldUnit || 'each', itemConversions: [] });
  if (!outputItem) throw new Error(`recipeCost: unknown output item "${recipe.outputItemId}"`);
  const stack = new Set(recipe.outputItemId ? [recipe.outputItemId] : []);
  return computeRecipe(recipe, outputItem, ctx, stack, orderType);
}

// ── Gross-profit helpers (against NET / ex-VAT selling price) ────────────────

/** Food-cost % = cost ÷ net price × 100. Returns null when price ≤ 0. */
export function foodCostPct(cost, netPrice) {
  const p = Number(netPrice);
  if (!(p > 0)) return null;
  return (Number(cost) / p) * 100;
}

/** GP in money = net price − cost. */
export function gpAmount(netPrice, cost) {
  return Number(netPrice) - Number(cost);
}

/** GP % = (net price − cost) ÷ net price × 100. Returns null when price ≤ 0. */
export function gpPct(netPrice, cost) {
  const p = Number(netPrice);
  if (!(p > 0)) return null;
  return ((p - Number(cost)) / p) * 100;
}

// ── Per-supplier cost attribution ────────────────────────────────────────────
/**
 * Break a recipe's plate cost down to the PURCHASED items that make it up.
 *
 * `computeRecipe` returns a single total, which is all GP needs. Attributing GP
 * to a *supplier* needs to know who contributed what — and only purchased items
 * carry a supplier (a MADE prep has none), so nested prep recipes are exploded
 * proportionally into their own purchased inputs until every penny lands on
 * something buyable.
 *
 * Mirrors `computeRecipe` exactly (order-type scoping, usablePct, wastagePct,
 * nested preps, cycle guard) so the parts always reconcile to the whole:
 *   sum(values of byItem) === recipeCost(...).totalCost
 * The parts are of the whole recipe; `plate` (5.12.304) is `total` over the portions a sale divides
 * by (salePortions), the cost of one sale, so a dish's GP is on the plate and each supplier's share stays cost / total.
 *
 * @param {object} recipe
 * @param {CostingCtx} ctx
 * @param {string|null} [orderType]
 * @param {boolean} [live] the rule of the database (portionsRule.js), read there when not given
 * @returns {{ byItem: Record<string, number>, total: number, portions: number, plate: number }} £ per purchased item
 */
export function costBreakdownByPurchasedItem(recipe, ctx, orderType = null, live = portionsRuleLive()) {
  if (!ctx.memo) ctx.memo = new Map();
  const outputItem = recipe.outputItemId
    ? ctx.itemsById?.[recipe.outputItemId]
    : (recipe.output || { baseUnit: recipe.yieldUnit || 'each', itemConversions: [] });
  if (!outputItem) throw new Error(`costBreakdownByPurchasedItem: unknown output item "${recipe.outputItemId}"`);

  const byItem = {};
  const stack = new Set(recipe.outputItemId ? [recipe.outputItemId] : []);
  const total = walk(recipe, outputItem, ctx, orderType, 1, byItem, stack);
  const portions = salePortions(recipe.yieldQty, recipe.yieldUnit, live);
  return { byItem, total, portions, plate: portions === 1 ? total : total / portions };
}

/** Accumulate `scale`-weighted line costs into `out`, exploding MADE components. */
function walk(recipe, outputItem, ctx, orderType, scale, out, stack) {
  const lines = [];
  let raw = 0;
  for (const line of recipe.lines || []) {
    if (!lineAppliesToOrderType(line, orderType, recipe.lines)) continue;
    const comp = ctx.itemsById?.[line.componentItemId];
    if (!comp) throw new Error(`costBreakdownByPurchasedItem: line references unknown item "${line.componentItemId}"`);
    const qtyBase = toBase(Number(line.qty), line.unit, comp);
    const usable = (line.usablePct == null ? 100 : Number(line.usablePct)) / 100;
    if (!(usable > 0)) throw new Error(`costBreakdownByPurchasedItem: usablePct must be > 0 (line "${line.componentItemId}")`);
    const cost = (qtyBase / usable) * componentUnitCost(line.componentItemId, ctx, stack);
    lines.push({ id: line.componentItemId, comp, cost });
    raw += cost;
  }
  const wastage = 1 + (Number(recipe.wastagePct) || 0) / 100;

  let attributed = 0;
  for (const l of lines) {
    const amount = l.cost * wastage * scale;
    const sub = ctx.recipesByOutputItem?.[l.id];
    if (l.comp.kind === 'MADE' && sub && !stack.has(l.id)) {
      // A prep has no supplier of its own — push its cost down onto the raw items
      // it is made from, in proportion to how that prep's own cost is composed.
      stack.add(l.id);
      const subRaw = walk(sub, l.comp, ctx, null, 1, {}, stack);   // measure only
      if (subRaw > 0) walk(sub, l.comp, ctx, null, amount / subRaw, out, stack);
      else out[l.id] = (out[l.id] || 0) + amount;                  // zero-cost prep — keep the penny
      stack.delete(l.id);
    } else {
      out[l.id] = (out[l.id] || 0) + amount;
    }
    attributed += amount;
  }
  return attributed;
}

/**
 * Which supplier does this stock item actually come from?
 *
 * `default_supplier_id` is an optional *preference* on the item — plenty of items
 * never have it set even though you clearly buy them from someone, because the
 * real purchasing link lives in `supplier_products`. Resolving only the default
 * therefore reports "no supplier" for items that plainly have one.
 *
 * Order: explicit default → the pack flagged preferred → the only pack → first.
 *
 * @param {object} item inventory item with optional supplierProducts[]
 * @returns {string|null} supplier id
 */
export function resolveItemSupplierId(item) {
  if (!item) return null;
  if (item.defaultSupplierId) return item.defaultSupplierId;
  return pickSupplierProduct(item)?.supplierId ?? null;
}

// pickSupplierProduct (preferred pack, then the default supplier's pack, then cheapest per base unit)
// lives in _shared/purchasingRules.js so the Manager app's server shares it; re-exported here for callers.
export { pickSupplierProduct };
