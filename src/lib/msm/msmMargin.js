// src/lib/msm/msmMargin.js
//
// MULTI SITE MENU (17 Oct 2026, v5.11.75): margin as you price (design 4c). Pure, tested
// (msmMargin.test.js). Gross profit against the NET (ex VAT) selling price, with the stock engine's
// own maths (lib/stock/costing.js gpPct, gpAmount), from each venue's OWN recipe cost (recipes are
// keyed by venue item id; nothing is costed centrally).
//
// No recipe = "No recipe", never a figure (a company with no recipes shows that everywhere).
// VAT is the site's rate for that product (the central tax name and percent mapped at that site);
// UK menu prices include VAT, so net = price / (1 + rate). Live tax_rates.rate is a fraction (0.2 is
// 20%, lib/tax.js netOf); a rate above 1 is read as a percent (msmModel.rateFraction).

import { gpPct, gpAmount, recipeCost } from '../stock/costing.js';
import { mapTaxRate } from '../../../supabase/functions/_shared/msmPlan.js';
import { effectiveTaxByType } from '../../../supabase/functions/_shared/msmTax.js';
import { siteOverridesAfter } from './msmOrderTypes.js';
import { resolveLineTaxRate } from '../tax.js';
import { rateFraction } from '../../../supabase/functions/_shared/msmModel.js';
import { headOfficeGpTarget } from '../hq/targets.js';

// The VAT key and the order type the till uses for an order type PRICE (round 2 review: a takeaway
// price's GP takes off the takeaway VAT, not the product's own).
const CHANNEL_TAX = { takeaway: ['takeaway', 'takeaway'], collection: ['takeaway', 'collection'], driveThru: ['takeaway', 'drive-thru'], dineIn: ['dine-in', 'dine-in'] };

const round2 = (n) => Math.round(n * 100 + (n >= 0 ? 1e-9 : -1e-9)) / 100;

/** Net (ex VAT) price of a VAT inclusive price. */
export function netOf(price, vatPct) {
  const p = Number(price);
  if (!Number.isFinite(p)) return null;
  return p / (1 + rateFraction(vatPct));
}

/**
 * One price's margin.
 *   price    the selling price at that site (VAT inclusive)
 *   vatPct   the VAT rate there, as tax_rates holds it (0.2 for 20%; 20 is read as 20% too)
 *   cost     the plate cost from the venue's recipe, or null when there is no recipe
 * Returns { noRecipe: true, words: 'No recipe' } or { net, cost, gp, gpPct, words }.
 */
export function marginFor({ price, vatPct = 0, cost = null, target = null }) {
  // 5.12.207: a package (a combo of other products) has no recipe of its own. Its cost is what is in it
  // (comboCost): { low, high, pack: true }. A choice in the package makes it a range, judged on its lowest GP.
  if (cost && typeof cost === 'object') {
    const lo = Number(cost.low), hi = Number(cost.high);
    if (!Number.isFinite(lo) || !Number.isFinite(hi)) return { noRecipe: true, words: 'No recipe' };
    const worst = marginFor({ price, vatPct, cost: Math.max(lo, hi), target });
    const best = marginFor({ price, vatPct, cost: Math.min(lo, hi), target });
    const range = worst.gpPct != null && best.gpPct != null && Math.round(worst.gpPct) !== Math.round(best.gpPct);
    return {
      ...worst, pack: true, range, costLow: round2(Math.min(lo, hi)), costHigh: round2(Math.max(lo, hi)), gpPctHigh: best.gpPct,
      words: range ? `${Math.round(worst.gpPct)} to ${Math.round(best.gpPct)}% GP` : worst.words,
    };
  }
  if (cost == null || !Number.isFinite(Number(cost))) return { noRecipe: true, words: 'No recipe' };
  const net = netOf(price, vatPct);
  // 5.12.203: a target is the recipe's own number, or { pct, from: 'company' } when the recipe has
  // none and the Head office target stands in (withCompanyTarget).
  const fromCompany = !!target && typeof target === 'object';
  const t = targetOf(fromCompany ? target.pct : target);
  const from = t != null && fromCompany ? { targetFrom: 'company' } : null;   // only said when it is not the recipe's own
  if (net == null) return { noRecipe: false, net: null, cost: Number(cost), gp: null, gpPct: null, target: t, ...from, under: null, words: 'No price' };
  const pct = gpPct(net, cost);
  const shown = pct == null ? null : Math.round(pct * 10) / 10;
  return {
    noRecipe: false, net: round2(net), cost: round2(Number(cost)), gp: round2(gpAmount(net, cost)),
    gpPct: shown,
    // 5.12.105: against the RECIPE's own Target GP. 5.12.203: a recipe with none is judged against the
    // Head office target (Head office, Targets: COGS %, so GP is 100 less it). No target at all, no verdict.
    target: t, ...from, under: t == null || shown == null ? null : shown < t,
    words: pct == null ? 'No price' : `${Math.round(pct)}% GP`,
  };
}

/**
 * The Head office target for one site, as a GP percent (5.12.203; Peter, 2 Dec 2026: "says no target
 * but there is a target ... that target should come from here [Head office, Targets] and should default
 * to standard if not set and then can be overridden"). Head office holds it as COGS %: green up to 30
 * means a product should keep 70% GP. The site's override wins, else the company band, else the built
 * in default (hq/targets.js resolveTargets). rows = the company's hq_targets rows.
 */
export function companyGpTarget(rows, locationId) {
  return headOfficeGpTarget(rows, locationId);   // one rule, shared with the Recipes screens (hq/targets.js)
}

/**
 * A site's targets with the Head office target behind them: .get(venueItemId) answers the recipe's
 * own Target GP when it has one, else { pct, from: 'company' }, else undefined (no company target
 * known). The grid, the product sheet and Change prices read it exactly as they read the Map.
 */
export function withCompanyTarget(recipeTargets, companyPct) {
  const own = recipeTargets && typeof recipeTargets.get === 'function' ? recipeTargets : new Map();
  const pct = targetOf(companyPct);
  return {
    get: (id) => (own.has(id) ? own.get(id) : pct == null ? undefined : { pct, from: 'company' }),
    has: (id) => own.has(id) || pct != null,
    companyPct: pct,
  };
}

/**
 * The cost of a package at one site (5.12.207; Peter, 2 Dec 2026: "the packages that are made up of
 * other products havent got GPs, its a combo with products included so it should have a GP").
 *   combo    the site menu item's combo: { steps: [{ included, min, max, pricing, selectionType, products: [{ itemId, qty }] }] }
 *   costOf   (venue item id) => that product's plate cost at the site, or null when it has no recipe
 * What counts: the steps whose products are in the package price (pricing 'set').
 *   an included step: every product in it, times its qty. One with no recipe: the package cannot be costed.
 *   a step the customer must choose from (min above 0): min picks. The cheapest picks make the low
 *     cost and the dearest the high one. Choices with no recipe are left out of the range.
 *   an optional step (min 0), or one whose products carry their own price ('own'): not counted.
 * Returns { low, high, pack: true } (low = high when nothing is chosen), or null when it cannot be costed.
 */
export function comboCost(combo, costOf) {
  const steps = Array.isArray(combo?.steps) ? combo.steps : [];
  const cost = (id) => { const c = typeof costOf === 'function' ? costOf(id) : null; return c != null && typeof c !== 'object' && Number.isFinite(Number(c)) ? Number(c) : null; };
  let low = 0, high = 0, counted = 0;
  for (const st of steps) {
    if (!st || st.pricing === 'own') continue;
    const products = Array.isArray(st.products) ? st.products.filter((p) => p && p.itemId != null) : [];
    if (st.included === true) {
      for (const p of products) {
        const c = cost(p.itemId);
        if (c == null) return null;
        const qty = Number(p.qty) > 0 ? Number(p.qty) : 1;
        low += c * qty; high += c * qty; counted += 1;
      }
      continue;
    }
    const picks = Math.trunc(Number(st.min) || 0);
    if (picks <= 0) continue;
    const costs = products.map((p) => cost(p.itemId)).filter((c) => c != null).sort((a, b) => a - b);
    if (!costs.length) return null;
    if (st.selectionType === 'multiple') {
      // each product once: the cheapest picks, and the dearest picks
      const n = Math.min(picks, costs.length);
      for (let i = 0; i < n; i++) { low += costs[i]; high += costs[costs.length - 1 - i]; }
    } else {
      low += costs[0] * picks; high += costs[costs.length - 1] * picks;
    }
    counted += 1;
  }
  if (!counted) return null;
  return { low, high, pack: true };
}

/** A recipe's Target GP as a number from 0 to 100, or null (none set, or not a number). */
export function targetOf(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? n : null;
}

/**
 * The colour a GP figure takes (5.12.105; Peter, 25 Nov 2026: "we cant just make this stuff up").
 * It used to be green from a fixed 60% that nobody chose. Now: 'good' at or above the recipe's own
 * Target GP, 'low' under it, and 'plain' when the recipe has no target (a figure, no verdict).
 */
export function gpTone(margin) {
  if (!margin || margin.noRecipe || margin.gpPct == null) return 'none';
  if (margin.under == null) return 'plain';
  return margin.under ? 'low' : 'good';
}

/**
 * The grid's one line: "62% GP · target 70%" or "62% GP · no target". The box is as wide as the old
 * "62% GP · cost 1.20", and three parts wrapped onto a second line and ran into the row below, so
 * the cost moves to the hover words (gpHoverWords) and stays on the product sheet.
 */
export function gpCellWords(margin) {
  if (!margin) return '';
  if (margin.noRecipe) return margin.words || 'No recipe';
  return `${margin.words} · ${margin.target == null ? 'no target' : `target ${Math.round(margin.target * 10) / 10}%`}`;
}

/** The hover words for a GP box: the cost, and the verdict against the recipe's target. */
export function gpHoverWords(margin, money = (n) => String(n)) {
  if (!margin || margin.noRecipe) return '';
  const cost = margin.pack
    ? (margin.range ? `A package: the products in it cost ${money(margin.costLow)} to ${money(margin.costHigh)}, by what is chosen. Judged on its lowest GP.`
      : `A package: the products in it cost ${money(margin.cost)}.`)
    : `Cost ${money(margin.cost)}.`;
  if (margin.target == null) {
    return margin.pack ? `${cost} No target could be read, so the figure is not judged.`
      : `${cost} This product's recipe has no Target GP, so the figure is not judged. Set one on the recipe (Produce, Recipes, Details).`;
  }
  const t = Math.round(margin.target * 10) / 10;
  const verdict = margin.under ? 'Under' : 'At or above';
  if (margin.targetFrom === 'company') {
    const ho = `${cost} ${verdict} the Head office target of ${t}% GP (Head office, Targets: COGS up to ${Math.round((100 - t) * 10) / 10}%).`;
    // a package has no recipe to carry a target of its own
    return margin.pack ? ho : `${ho} To give this product its own target, set Target GP on its recipe (Produce, Recipes, Details).`;
  }
  return margin.pack ? `${cost} ${verdict} its target of ${t}%.` : `${cost} ${verdict} its recipe's Target GP of ${t}%.`;
}

/** "62% GP · cost 1.20 · target 70%" or "... · no target set". */
export function gpWordsWithTarget(margin, money = (n) => String(n)) {
  if (!margin) return '';
  if (margin.noRecipe) return margin.words || 'No recipe';
  const target = margin.target == null ? 'no target set' : `target ${Math.round(margin.target * 10) / 10}%${margin.targetFrom === 'company' ? ' (Head office)' : ''}`;
  const cost = margin.pack && margin.range ? `${money(margin.costLow)} to ${money(margin.costHigh)}` : money(margin.cost);
  return `${margin.words} · cost ${cost} · ${target}`;
}

/**
 * A venue's plate costs by venue item id, from its recipes (menu_item_recipes rows) and a costing
 * context built with the stock engine (buildCostingCtx). A recipe that cannot be costed (a missing
 * ingredient price) is left out, so it reads "No recipe", never a wrong figure.
 *   links     [{ menu_item_id, recipe_id, portion }]
 *   recipes   Map or object recipeId -> recipe
 *   ctx       the costing context
 */
export function plateCosts(links, recipes, ctx) {
  const get = (id) => (recipes instanceof Map ? recipes.get(id) : recipes?.[id]);
  const out = new Map();
  for (const l of links || []) {
    const r = get(l.recipe_id);
    if (!r) continue;
    try {
      // 5.12.304: 1 portion of the recipe (its total over the portions it makes), times the link's portion
      const c = recipeCost(r, ctx).plateCost * (Number(l.portion) > 0 ? Number(l.portion) : 1);
      if (Number.isFinite(c)) out.set(l.menu_item_id, c);
    } catch { /* not costable: "No recipe" */ }
  }
  return out;
}

/**
 * Margins for the grid's Show GP mode: per product, per site.
 *   central    { products, productSites }
 *   costs      { [locationId]: Map(venueItemId -> cost) }   (loaded one venue at a time)
 *   vat        { [locationId]: (product) => vatPct }         (the site's mapped rate)
 * Returns Map(productId -> Map(locationId -> marginFor(...))).
 */
export function siteMargins(central, costs, vat, targets = null) {
  const prices = new Map((central?.products || []).map((p) => [p.id, p]));
  const out = new Map();
  for (const ps of central?.productSites || []) {
    const p = prices.get(ps.product_id);
    if (!p) continue;
    const price = ps.price != null ? Number(ps.price) : Number(p.default_price);
    const costMap = costs?.[ps.location_id];
    const cost = costMap ? (costMap.get(ps.venue_item_id) ?? null) : null;
    const pct = typeof vat?.[ps.location_id] === 'function' ? vat[ps.location_id](p) : Number(p.tax_rate_percent) || 0;
    if (!out.has(p.id)) out.set(p.id, new Map());
    const target = targets?.[ps.location_id] ? (targets[ps.location_id].get(ps.venue_item_id) ?? null) : null;
    out.get(p.id).set(ps.location_id, marginFor({ price, vatPct: pct, cost, target }));
  }
  return out;
}

/**
 * GP before and after for the Change prices preview rows (msmPrice.js applyPriceChange rows).
 * Returns the rows with { gpBefore, gpAfter } added.
 */
export function withMargins(rows, central, costs, vat, targets = null) {
  const prod = new Map((central?.products || []).map((p) => [p.id, p]));
  const ps = new Map((central?.productSites || []).map((r) => [`${r.product_id}|${r.location_id}`, r]));
  return (rows || []).map((r) => {
    if (!r.locationId) return { ...r, gpBefore: null, gpAfter: null };
    const p = prod.get(r.productId);
    const s = ps.get(`${r.productId}|${r.locationId}`);
    const cost = s && costs?.[r.locationId] ? (costs[r.locationId].get(s.venue_item_id) ?? null) : null;
    const pct = typeof vat?.[r.locationId] === 'function' ? vat[r.locationId](p, r.channel || null) : Number(p?.tax_rate_percent) || 0;
    const target = s && targets?.[r.locationId] ? (targets[r.locationId].get(s.venue_item_id) ?? null) : null;
    return { ...r, gpBefore: marginFor({ price: r.before, vatPct: pct, cost, target }), gpAfter: marginFor({ price: r.after, vatPct: pct, cost, target }) };
  });
}

/**
 * The VAT percent to take off a site's price for its GP (17 Oct review): the site's OWN rate
 * (a kept tax_rate_id, else the group's rate mapped there by name and percent, as publish does),
 * and 0 when that rate is exclusive (US sales tax is added on top: the menu price is already net).
 * taxRates null (not read) falls back to the group's percent.
 */
export function siteVatPct(product, ps, taxRates, channel = null, productById = null) {
  const groupPct = Number(product?.tax_rate_percent) || 0;
  if (!Array.isArray(taxRates)) return groupPct;
  const kept = ps?.kept && typeof ps.kept === 'object' && Object.prototype.hasOwnProperty.call(ps.kept, 'tax_rate_id');
  const id = kept ? ps.kept.tax_rate_id : mapTaxRate(product, taxRates).id;
  // An order type price: that order type's VAT, as publish leaves the site's overrides and as the
  // till resolves it (lib/tax.js resolveLineTaxRate).
  if (channel && CHANNEL_TAX[channel]) {
    const [, orderType] = CHANNEL_TAX[channel];
    const tbt = effectiveTaxByType(product, productById || new Map());
    const keptTax = ps?.kept && typeof ps.kept === 'object' ? ps.kept.tax_overrides : null;
    const { overrides } = siteOverridesAfter(tbt, keptTax, taxRates);
    const { rate } = resolveLineTaxRate({ taxRateId: id, taxOverrides: overrides }, taxRates, orderType);
    if (rate) return rate.type === 'exclusive' ? 0 : Number(rate.rate) || 0;
  }
  const r = id ? taxRates.find((x) => x && x.id === id) : null;
  if (!r) return groupPct;
  if (r.type === 'exclusive') return 0;
  return Number(r.rate) || 0;
}

/** { [locationId]: (product, channel?) => vatPct } for withMargins and the grid, from each site's rates. */
export function vatMaps(central, ratesByLoc) {
  const ps = new Map((central?.productSites || []).map((r) => [`${r.product_id}|${r.location_id}`, r]));
  const byId = new Map((central?.products || []).map((p) => [p.id, p]));
  const out = {};
  for (const loc of Object.keys(ratesByLoc || {})) {
    out[loc] = (p, channel = null) => siteVatPct(p, ps.get(`${p?.id}|${loc}`), ratesByLoc[loc], channel, byId);
  }
  return out;
}
