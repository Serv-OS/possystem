/**
 * stock/recipeRules.js: the rules behind the company recipe screens (multi site stock Drop 2,
 * mockup scrRecipes and scrRecipe, contract 3.2). Pure: no browser, no database, so node --test
 * drives every rule (recipeRules.test.js). The screens in src/backoffice/sections/produce/ only
 * draw what these answer and call the save functions (stockApi). Nothing here decides who may
 * save: the database does (stock_co__guard); these only grey what it would refuse.
 *
 *   recipeTabs(multi), startTabOf          the tabs of the recipe page
 *   KIND_WORDS, FOOD_KIND_WORDS, HOW_WORDS  Dish, Batch, Prep; Food, Drink, Meal deal; Bought in...
 *   rangeWords, gpWords, costWords          '85.0% to 87.0%', '41p avg', '£3.20 to £3.40'
 *   priceForTargetGp, belowTarget           the Under and Below target rules
 *   siteRowModel(site, detail, costs)       one row of the Sites tab
 *   FIELD_WORDS, conflictRows               someone saved first
 *   allergenLabel, factsWords, cardSteps    the Allergens tab, the facts line, the recipe card
 *   toCompanyLines, lineUnitOptions         the lines editor in the company form
 *   filtersToServer, exportRows             the list
 *   detailsDraft, detailsPatch, recipeFields  the Details tab and create mode
 *   dishPortions, plateLabel, wholeBatchSaleWords, withKind  a recipe's Yield as portions (5.12.304, below)
 *   costViewWords, totalLabel                the cost rows' words, by the order type shown
 *
 * 5.12.304 (the owner's rule, 14 Dec 2026): a recipe's Yield is how many portions it makes. A sale of
 * 1 takes every line divided by it, and the plate cost (and GP) is the total divided by it
 * (costing.js recipePortions, the SQL stock_recipe_portions). A dish's Yield is always a count of
 * portions: the Details tab shows "Portions this recipe makes" and saves it as each.
 */

import { ALLERGENS } from '../../data/seed.js';
import { UNITS, US_UNITS, ALL_UNITS } from './units.js';
import { isUsSite } from './stockRegion.js';
import { money } from '../currency.js';
import { conflictRows as itemConflictRows, changeWords as itemChangeWords, valueWords } from './itemPageRules.js';
import { sitesText } from './siteScope.js';
import { fmtVenueDate } from '../venueDate.js';
import { recipePortions, salePortions, isCountYieldUnit, perPortion, ORDER_TYPE_LABELS } from './costing.js';
import { portionsRuleLive } from './portionsRule.js';
import { activeText } from '../venueWords.js';   // 5.12.314: UK and US words

const num = (v) => (v == null || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
const round = (v, places = 3) => { const f = 10 ** places; return Math.round(Number(v) * f) / f; };
const text = (v) => { const s = String(v ?? '').trim(); return s === '' ? null : s; };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// ── Tabs ─────────────────────────────────────────────────────────────────────

const TABS = Object.freeze([
  Object.freeze({ id: 'details', value: 'details', key: 'details', label: 'Details' }),
  Object.freeze({ id: 'ingredients', value: 'ingredients', key: 'ingredients', label: 'Ingredients' }),
  Object.freeze({ id: 'steps', value: 'steps', key: 'steps', label: 'Steps' }),
  Object.freeze({ id: 'sites', value: 'sites', key: 'sites', label: 'Sites' }),
  Object.freeze({ id: 'allergens', value: 'allergens', key: 'allergens', label: 'Allergens and nutrition' }),
  Object.freeze({ id: 'card', value: 'card', key: 'card', label: 'Recipe card' }),
  Object.freeze({ id: 'changes', value: 'changes', key: 'changes', label: 'Changes' }),
]);

/** Details, Ingredients, Steps, Sites, Allergens and nutrition, Recipe card, Changes (Sites reads Price and GP for one site). */
export function recipeTabs(multi) {
  return multi ? TABS.slice() : TABS.map((t) => (t.value === 'sites' ? { ...t, label: 'Price and GP' } : t));
}

/** The tab the page opens on: the asked one when it is there, else Details. */
export function startTabOf(tabs, wanted) {
  return (tabs || []).some((t) => t.value === wanted) ? wanted : 'details';
}

// ── Words ────────────────────────────────────────────────────────────────────

export const KIND_WORDS = Object.freeze({ dish: 'Dish', batch: 'Batch', prep: 'Prep' });
export const KIND_CHOICES = Object.freeze([
  Object.freeze({ value: 'dish', label: 'Dish' }),
  Object.freeze({ value: 'batch', label: 'Batch' }),
  Object.freeze({ value: 'prep', label: 'Prep' }),
]);
export const FOOD_KIND_WORDS = Object.freeze({ food: 'Food', drink: 'Drink', meal_deal: 'Meal deal' });
export const FOOD_KIND_CHOICES = Object.freeze([
  Object.freeze({ value: 'food', label: 'Food' }),
  Object.freeze({ value: 'drink', label: 'Drink' }),
  Object.freeze({ value: 'meal_deal', label: 'Meal deal' }),
]);
export const HOW_WORDS = Object.freeze({ bought: 'Bought in', batches: 'Made here', to_order: 'Made to order' });
export const HOW_CHOICES = Object.freeze([
  Object.freeze({ value: 'bought', label: 'Bought in' }),
  Object.freeze({ value: 'batches', label: 'Made here' }),
  Object.freeze({ value: 'to_order', label: 'Made to order' }),
]);
export const RESOLVED_WORDS = Object.freeze({ msm: 'menu', master_id: 'master', name: 'name', hand: 'by hand' });

const KIND_TO_TYPE = Object.freeze({ dish: 'MENU', batch: 'BATCH', prep: 'PREP' });
const TYPE_TO_KIND = Object.freeze({ MENU: 'dish', BATCH: 'batch', PREP: 'prep' });

/** The company kind (dish, batch, prep) as the recipe_type the save function reads (MENU, BATCH, PREP). */
export const kindToType = (kind) => KIND_TO_TYPE[kind] || 'MENU';
/** A site recipe_type back to the company kind. */
export const typeToKind = (type) => TYPE_TO_KIND[String(type || '').toUpperCase()] || 'dish';

/** '85.0%' from a number; '' for nothing. */
export function pctWords(v) {
  const n = num(v);
  return n == null ? '' : `${n.toFixed(1)}%`;
}

/**
 * A range in words: one value when low and high read the same ('85.0%'), else 'low to high'
 * ('85.0% to 87.0%', '£3.20 to £3.40'). Nothing on both sides is ''.
 */
export function rangeWords(low, high, fmt = (v) => String(v)) {
  const l = num(low);
  const h = num(high);
  if (l == null && h == null) return '';
  if (l == null || h == null) return fmt(l ?? h);
  const a = fmt(Math.min(l, h));
  const b = fmt(Math.max(l, h));
  return a === b ? a : `${a} to ${b}`;
}

/** GP in words: '85.0%' or '85.0% to 87.0%'. */
export function gpWords(low, high) {
  return rangeWords(low, high, pctWords);
}

/** A cost in words: under one pound reads in pence ('41p'); else money ('£2.14'). Other currencies: money. */
export function costWords(v, currency = null) {
  const n = num(v);
  if (n == null) return '';
  const sym = money(0, currency).replace(/[0-9.,]/g, '');
  if (sym === '£' && Math.abs(n) < 1 && n !== 0) return `${Math.round(Math.abs(n) * 100)}p`;
  return money(n, currency);
}

/** The Cost (avg) cell of the company view: '41p avg'; the one site view reads '41p'. */
export function costAvgWords(v, currency = null, { oneSite = false } = {}) {
  const w = costWords(v, currency);
  if (!w) return '';
  return oneSite ? w : `${w} avg`;
}

/** A price range in words: '£3.20' or '£3.20 to £3.40'. */
export function priceWords(low, high, currency = null) {
  return rangeWords(low, high, (v) => money(v, currency));
}

/** The price a plate must sell at (net) to hit the target GP: cost / (1 - target / 100). */
export function priceForTargetGp(cost, targetPct) {
  const c = num(cost);
  const t = num(targetPct);
  if (c == null || t == null || t >= 100) return null;
  return round(c / (1 - t / 100), 4);
}

/** A net price with the site's VAT back on, from what the menu charges there (gross over net); the net price when that is not known. */
function priceWithVat(netPrice, gross, net) {
  if (netPrice == null) return null;
  return gross != null && net != null && net > 0 ? round(netPrice * (gross / net), 2) : netPrice;
}

/** Below target: the lowest GP in scope sits under the recipe's target (the server's flag wins when it is there). */
export function belowTarget(row) {
  if (!row) return false;
  if (typeof row.below_target === 'boolean') return row.below_target;
  const gp = num(row.gp_low ?? row.gp_pct);
  const target = num(row.gp_target_pct);
  return gp != null && target != null && gp < target;
}

/**
 * The target a recipe row is judged by (5.12.204): its own Target GP, else the Head office target.
 * { pct, fromHeadOffice } with pct null when there is neither.
 */
export function targetOfRow(row, headOfficeTarget = null) {
  const own = num(row?.gp_target_pct);
  const pct = own ?? num(headOfficeTarget);
  return { pct, fromHeadOffice: own == null && pct != null };
}

/** Below target with the Head office target standing in: the row's own rule first, else GP under it. */
export function belowTargetWith(row, gpPct, headOfficeTarget = null) {
  const t = targetOfRow(row, headOfficeTarget);
  if (!t.fromHeadOffice) return belowTarget(row);
  const g = num(gpPct);
  return g != null && g < t.pct;
}

/** Under: one site's GP sits under the target. */
export function underTarget(gpPct, targetPct) {
  const g = num(gpPct);
  const t = num(targetPct);
  return g != null && t != null && g < t;
}

/** '2 recipes change at 5 sites' / '1 recipe changes at 1 site'; a one site company reads '2 recipes change'. */
export function swapWords({ recipes = 0, sites = 0, single = false } = {}) {
  const r = Number(recipes) || 0;
  const s = Number(sites) || 0;
  if (single) return `${r} recipe${r === 1 ? ' changes' : 's change'}`;
  return `${r} recipe${r === 1 ? ' changes' : 's change'} at ${s} site${s === 1 ? '' : 's'}`;
}

/** 'When the customer picks Oat milk then replace Whole milk with Oat milk' / '... then remove Cheddar'. */
export function optionRuleWords(rule, names = {}) {
  const r = rule || {};
  const known = (id) => (id && names && names[id]) || null;
  const nameOf = (id, fallback) => known(id) || fallback || 'an ingredient';
  const option = r.option_name || known(r.option_company_item_id) || r.option_item_name || 'the option';
  if (r.kind === 'remove') return `When the customer picks ${option} then remove ${nameOf(r.removes_item_id, r.removes_item_name)}`;
  return `When the customer picks ${option} then replace ${nameOf(r.replaces_item_id, r.replaces_item_name)} with ${nameOf(r.option_company_item_id, r.option_item_name)}`;
}

/**
 * The pill of one site under an option rule: 'Found at Leeds (menu)' or 'Not found at Leeds: link it'.
 * single (a one site company): 'Found on your menu' or 'Not found on your menu: link it'.
 */
export function optionSiteWords(siteRow, siteName, single = false) {
  const name = siteName || 'this site';
  if (single) return siteRow?.site_modifier_id ? { found: true, words: 'Found on your menu' } : { found: false, words: 'Not found on your menu: link it' };
  if (!siteRow || !siteRow.site_modifier_id) return { found: false, words: `Not found at ${name}: link it` };
  return { found: true, words: `Found at ${name} (${RESOLVED_WORDS[siteRow.resolved_by] || siteRow.resolved_by || 'by hand'})` };
}

/** 'Latte is on at Leeds. 4 ingredients were ticked there.' */
export function tickWords(recipeName, siteName, itemsAdded) {
  const n = Number(itemsAdded) || 0;
  return `${recipeName} is on at ${siteName}. ${n} ingredient${n === 1 ? ' was' : 's were'} switched on there.`;
}

/** The untick question. */
export function untickWords(recipeName, siteName) {
  return `Take ${recipeName} off ${siteName}? Its POS product is unlinked and its sales there show under Recipe missing.`;
}

/** The archive question (single: a one site company, which has no "every site"). */
export function archiveWords(recipeName, single = false) {
  if (single) return `Archive ${recipeName}? It is taken off its POS product. Its history is kept, and you can restore it.`;
  return `Archive ${recipeName}? Its POS products are unlinked at every site. Archived recipes keep their history.`;
}

/** 'Sales totals cover the last 7 days.' */
export function daysHeldWords(n) {
  const d = Number(n) || 0;
  return `Sales totals cover the last ${d} day${d === 1 ? '' : 's'}.`;
}

/** The 'Not yet' refusal of Made to order while a site holds the made item (55000). */
export function notYetWords(error) {
  const words = error?.message || String(error || '');
  const is = (error?.code === '55000' || /still holds/i.test(words)) && /Made to order/i.test(words);
  return is ? { title: 'Not yet', words, note: 'That stock would never come off if sales took the raw ingredients instead.' } : null;
}

/** A cost line that could not be costed: 'No price yet', 'Unit not understood', 'Not at <site>'. */
export function missingWords(why, siteName = '') {
  const w = String(why || '').toLowerCase();
  if (w.includes('price') || w.includes('cost')) return 'No price yet';
  if (w.includes('unit') || w.includes('pack') || w.includes('usable')) return 'Unit not understood';
  if (w.includes('site') || w.includes('not at') || w.includes('item')) return siteName ? `Not at ${siteName}` : 'Not at this site';
  return why ? String(why) : 'Not costed';
}

/**
 * '<Dish> · <Drink> · sold as <Latte Regular> · target GP 80%' (sold as 'Not linked yet' when nothing is).
 * single (a one site company): a batch or prep that no POS product sells says nothing about it.
 */
export function subLine(recipe, soldAs = [], single = false) {
  const r = recipe || {};
  const names = [...new Set((soldAs || []).filter(Boolean))];
  const parts = [KIND_WORDS[r.kind] || 'Dish'];
  if (FOOD_KIND_WORDS[r.food_kind]) parts.push(FOOD_KIND_WORDS[r.food_kind]);
  if (names.length || !single || (r.kind || 'dish') === 'dish') parts.push(`sold as ${names.length ? names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '') : 'Not linked yet'}`);
  if (num(r.gp_target_pct) != null) parts.push(`target GP ${round(num(r.gp_target_pct), 1)}%`);
  return parts.join(' · ');
}

/** The Sites cell of the list: 'All 7', '5 of 7', '<site>', 'Local to <site>', 'None yet'. */
export function sitesCell({ onIds, scopeIds, siteById, localId = null } = {}) {
  const w = sitesText({ onIds, scopeIds, siteById, localId });
  return w === 'None here' ? 'None yet' : w;
}

/** The yield in words: '10 L', '20 patties', '1 plate' for a dish of 1 portion, '4 portions' for more. */
export function yieldWords(recipe, outputName = '') {
  const r = recipe || {};
  const q = num(r.yield_qty);
  const unit = text(r.yield_unit);
  if (r.kind === 'dish' && (q == null || q === 1) && (!unit || unit === 'each')) return '1 plate';
  if (r.kind === 'dish') { const p = dishPortions(r); return p === 1 ? '1 plate' : `${round(p, 3)} portions`; }
  if (q == null) return outputName || '';
  const u = unit === 'each' ? (outputName || 'each') : (unit || 'each');
  return `${round(q, 3)} ${u}`;
}

/**
 * The order type a dish's cost rows are for, in words: 'eat in' for the base recipe ('all', costed as eat
 * in) and for Dine-in; otherwise the order type's own name, lower case ('takeaway', 'drive thru').
 * 5.12.304 (review): the rows follow the order type picked on the Ingredients tab, as the figures do.
 */
export function costViewWords(view = 'all') {
  const v = (text(view) || '').toLowerCase();
  if (!v || v === 'all' || v === 'dine-in') return activeText('[[eat in]]');
  return (ORDER_TYPE_LABELS[v] || v).toLowerCase();
}

/**
 * 'Cost (eat in)' for a dish of 1 portion; 'Cost of all 4 portions (eat in)' for a dish that makes 4
 * (5.12.304: the plate is then its own row, plateLabel); 'Batch cost' for a batch or prep. view: the
 * order type the Ingredients tab shows ('all', 'takeaway', ...), so the words say what the figure counts.
 */
export function totalLabel(recipe, view = 'all') {
  if ((recipe?.kind || 'dish') !== 'dish') return 'Batch cost';
  const p = dishPortions(recipe);
  const ot = costViewWords(view);
  return p === 1 ? `Cost (${ot})` : `Cost of all ${round(p, 3)} portions (${ot})`;
}

/** 5.12.304: the row under a dish of more than 1 portion: the cost of 1 portion, what one sale takes. */
export const plateLabel = (view = 'all') => `Cost of 1 portion (${costViewWords(view)})`;

/**
 * 5.12.304: how many portions a dish makes, as its Details tab shows it: a yield in a count (each,
 * dozen, no unit) is that many each; a weight or volume (an old dish saved as 4 kg) is 1, because that
 * is what a sale divides by (costing.js recipePortions). Always above 0.
 */
export function dishPortions(recipe) {
  return recipePortions(recipe?.yield_qty, recipe?.yield_unit);
}

/**
 * 5.12.304: the words under a batch or prep that a POS product sells when a sale takes the whole batch,
 * so it is said, never silent. null when a sale takes 1 portion of it, or the batch makes exactly 1.
 *   a count yield (each, dozen, no unit): after the database update (20270129a, portionsRule.js) a sale
 *     takes 1 of it, so the words show only before it: 'Each sale takes the whole batch (20 each) until a
 *     database update runs.'
 *   a weight or volume yield (10 l): 1 portion before the update and after it (the database's rule), so a
 *     sale takes the whole batch either way, and the words say how to sell 1 of many, before the update
 *     too (5.12.304 review: they never promise that the update changes it).
 */
export function wholeBatchSaleWords(recipe, live = portionsRuleLive()) {
  const r = recipe || {};
  if ((r.kind || 'dish') === 'dish') return null;
  const q = num(r.yield_qty);
  if (isCountYieldUnit(r.yield_unit)) {
    if (live || recipePortions(q, r.yield_unit) === 1) return null;
    return `Each sale takes the whole batch (${round(q, 3)} ${text(r.yield_unit) || 'each'}) until a database update runs.`;
  }
  if (q == null || q === 1) return null;
  return `Each sale takes the whole batch (${round(q, 3)} ${text(r.yield_unit)}). To sell 1 of many, give the batch a count yield, such as 20 each.`;
}

/** 'Cost per L' for a batch or prep (its yield unit, or the made item's base unit). */
export function perYieldLabel(recipe, baseUnit = 'each') {
  const unit = text(recipe?.yield_unit) || baseUnit || 'each';
  return `Cost per ${unit}`;
}

// ── Allergens and facts ──────────────────────────────────────────────────────

const LABELS = Object.freeze(Object.fromEntries((ALLERGENS || []).map((a) => [a.id, a.label])));

/** The label of an allergen id ('Tree nuts' for nuts); an unknown id reads as its own word. */
export function allergenLabel(id) {
  const k = String(id ?? '').trim().toLowerCase();
  if (!k) return '';
  if (LABELS[k]) return LABELS[k];
  return k[0].toUpperCase() + k.slice(1).replace(/_/g, ' ');
}

/** 'Milk, Gluten' from a list of ids; '' for none. */
export function allergenWords(ids) {
  const list = [...new Set((Array.isArray(ids) ? ids : []).filter(Boolean).map((x) => String(x).trim().toLowerCase()))];
  return list.map(allergenLabel).join(', ');
}

/**
 * The Checked cell of a facts row: 'Not checked yet' (neutral), 'Checked by <name>, <day>' (good)
 * or 'Check again: <words>' (warn). tz is the venue's time zone for the day.
 */
export function factsWords(row, tz = null) {
  const r = row || {};
  if (r.needs_check) {
    const w = String(r.check_words || '').trim();
    const words = w ? (w.toLowerCase().startsWith('check again') ? w : `Check again: ${w}`) : 'Check again: the ingredients changed';
    return { state: 'check_again', tone: 'warn', words };
  }
  if (r.checked_at) {
    const day = fmtVenueDate(r.checked_at, tz, { year: false });
    const who = text(r.checked_by_name) || 'someone';
    return { state: 'checked', tone: 'good', words: day ? `Checked by ${who}, ${day}` : `Checked by ${who}` };
  }
  return { state: 'not_checked', tone: 'neutral', words: 'Not checked yet' };
}

/** Signed off: checked and nothing to check again (the PPDS label prints only then). */
export function signedOff(row) {
  return !!row && !!row.checked_at && !row.needs_check;
}

/** The PPDS refusal words. */
export const PPDS_NOT_CHECKED = 'Check the allergens first. The label prints once the recipe is checked.';

/** The one site facts line: the pieces in order (allergens, may contain, kcal). */
export function factsLineWords(row) {
  const r = row || {};
  const out = [];
  const al = allergenWords(r.allergens);
  out.push(al ? `Allergens: ${al}` : 'Allergens: none from the ingredients yet');
  const mc = allergenWords(r.may_contain);
  if (mc) out.push(`May contain: ${mc}`);
  const kcal = num(r.kcal);
  if (kcal != null) out.push(`${Math.round(kcal)} kcal a portion`);
  return out;
}

/** The steps of a method typed as text: one rule for every screen (lib/recipeCard.js). */
export { cardSteps } from '../recipeCard.js';

// ── Lines in the company form ────────────────────────────────────────────────

/** The unit token a line shows: '@' plus the company pack id for a pack line, else its unit code. */
export function lineToken(line) {
  const l = line || {};
  if (l.pack_id) return `@${l.pack_id}`;
  const u = String(l.unit || '').trim();
  if (u.startsWith('@') && u.length > 1) return u;
  return u && u !== '@' ? u : (l.base_unit || 'each');
}

let keySeq = 0;
/** The detail read's lines in the editor's shape (a client key on each). */
export function editorLinesOf(detailLines) {
  return (detailLines || []).filter(Boolean).map((l, i) => ({
    key: l.id || l.key || `line-${++keySeq}-${i}`,
    id: l.id || null,
    component_item_id: l.component_item_id,
    name: l.name || '',
    base_unit: l.base_unit || 'each',
    kind_at_site: l.kind_at_site || null,
    qty: l.qty == null ? '' : l.qty,
    unit: lineToken(l),
    pack_id: l.pack_id || null,
    packs: Array.isArray(l.packs) ? l.packs : [],
    usable_pct: l.usable_pct == null ? 100 : l.usable_pct,
    order_types: Array.isArray(l.order_types) && l.order_types.length ? l.order_types : null,
    note: l.note || null,
    sort_order: l.sort_order ?? i,
  }));
}

/** A new editor line for a picked item (itemsPage row plus its packs from the detail read). */
export function newEditorLine(item, packs = [], { orderTypes = null } = {}) {
  const it = item || {};
  return {
    key: `new-${++keySeq}`,
    id: null,
    component_item_id: it.id,
    name: it.name || '',
    base_unit: it.base_unit || 'each',
    kind_at_site: null,
    qty: 1,
    unit: it.base_unit || 'each',
    pack_id: null,
    packs: (packs || []).filter((p) => p && !p.archived_at).map((p) => ({ id: p.id, name: p.name, qty_in_base: p.qty_in_base })),
    usable_pct: 100,
    order_types: Array.isArray(orderTypes) && orderTypes.length ? orderTypes : null,
    note: null,
    sort_order: 0,
  };
}

/**
 * The editor's lines as stock_save_recipe p_lines (the company form): a pack token '@<pack id>'
 * becomes unit '@' with pack_id; a line with no item or a quantity of 0 or less is left out.
 */
export function toCompanyLines(lines) {
  const out = [];
  for (const l of lines || []) {
    if (!l || !l.component_item_id) continue;
    const qty = num(l.qty);
    if (qty == null || qty <= 0) continue;
    const token = lineToken(l);
    const row = {
      component_item_id: l.component_item_id,
      qty,
      usable_pct: num(l.usable_pct) == null ? 100 : num(l.usable_pct),
      sort_order: out.length,
      note: text(l.note),
      order_types: Array.isArray(l.order_types) && l.order_types.length ? l.order_types : null,
    };
    if (token.startsWith('@')) { row.unit = '@'; row.pack_id = token.slice(1); } else { row.unit = token; }
    out.push(row);
  }
  return out;
}

/** Every line's quantity times the factor (6 places), for Make sizes and Clone previews. */
export function scaleLines(lines, factor) {
  const f = num(factor);
  if (f == null || f <= 0) return (lines || []).slice();
  return (lines || []).map((l) => ({ ...l, qty: l && num(l.qty) != null ? round(num(l.qty) * f, 6) : l?.qty }));
}

const US_LINE_UNITS = Object.freeze(Object.fromEntries(Object.entries(ALL_UNITS).filter(([code]) => !['floz', 'pt', 'gal'].includes(code))));

/**
 * The unit choices of one line: its item's packs first (largest first, '@' plus the pack id,
 * labelled by the pack name), the base unit, then the other units of the same dimension.
 */
export function lineUnitOptions(line, units = UNITS) {
  const l = line || {};
  const base = l.base_unit || 'each';
  // 5.12.57: an item counted in a US unit offers the US units and metric beside it (never the UK imperial ones)
  if (units === UNITS && Object.prototype.hasOwnProperty.call(US_UNITS, base)) units = US_LINE_UNITS;
  const dim = units[base]?.dimension || null;
  const out = [];
  const packs = [...(l.packs || [])].filter((p) => p && p.id).sort((a, b) => Number(b.qty_in_base) - Number(a.qty_in_base));
  for (const p of packs) out.push({ token: `@${p.id}`, label: `${p.name} (${String(round(num(p.qty_in_base) ?? 0, 3))} ${base})` });
  out.push({ token: base, label: base });
  for (const [code, u] of Object.entries(units)) if (code !== base && dim && u.dimension === dim) out.push({ token: code, label: code });
  const cur = lineToken(l);
  if (cur && !out.some((o) => o.token === cur)) out.unshift({ token: cur, label: cur.startsWith('@') ? (l.pack_name || 'pack') : cur });
  return out;
}

// ── Someone saved first ──────────────────────────────────────────────────────

/** The recipe's fields in plain words (the change log and the saved first table). */
export const FIELD_WORDS = Object.freeze({
  name: 'Name',
  kind: 'Kind',
  recipe_type: 'Kind',
  food_kind: 'Type',
  meal_food_pct: 'Food %',
  output_item_id: 'Made item',
  yield_qty: 'Yield',
  yield_unit: 'Yield unit',
  portion_weight_g: 'Portion weight (g)',
  cooking_yield_pct: 'Cooking yield (%)',
  get wastage_pct() { return activeText('[[Wastage]] (%)'); },
  shelf_life_days: 'Shelf life (days)',
  gp_target_pct: 'Target GP (%)',
  msm_product_id: 'Menu product',
  photo: 'Photo link',
  method: 'Method',
  step_pictures: 'Photos and videos on the steps',
  lines: 'Ingredients',
  local_location_id: 'Local to',
  archived_at: 'Archived',
  on_here: 'On at site',
  menu_item_id: 'POS product',
  site_menu_item_id: 'POS product',
  portion: 'Portion',
  how: 'How the site gets it',
  supply_mode: 'How the site gets it',
  why_on: 'Why it is here',
  linked_at: 'Linked',
  option_rule: 'Option rule',
  sizes: 'Sizes',
  restricted: 'Restricted',
  updated_by: 'Changed by',
  created: 'Made',
  suggestion: 'Suggested change',
});

/** 5.12.57: the field words of a site: 'POS item' for Till product at a US site. */
export function recipeFieldWords(currency = null) {
  return isUsSite(currency) ? Object.freeze({ ...FIELD_WORDS, menu_item_id: 'POS item', site_menu_item_id: 'POS item' }) : FIELD_WORDS;
}

/** The saved first table rows for a recipe: the fields where two versions differ. */
export function conflictRows(draft, fresh, fieldWords = FIELD_WORDS, opts = {}) {
  return itemConflictRows(draft, fresh, fieldWords || FIELD_WORDS, opts);
}

/** One change log row of a recipe as { who, what, old, new }, the recipe's field words first. */
export function recipeChangeWords(row, siteById, opts = {}) {
  const r = row || {};
  const field = r.field || '';
  const base = itemChangeWords(r, siteById, opts);
  const fw = recipeFieldWords(opts.currency); // 5.12.57: the row's site words
  // the item rule already says these in full (Ticked at <site>, Made, Suggested a change, the cost)
  if (['on_here', 'created', 'suggestion', 'current_cost'].includes(field) || r.kind === 'cost' || !fw[field]) return base;
  const site = siteNameOf(siteById, r.location_id);
  const what = site ? `${fw[field]}, ${site}` : fw[field];
  const words = (v, table) => (v == null ? 'None' : (table[v] || valueWords(field, v, opts)));
  if (field === 'kind' || field === 'recipe_type') {
    const w = (v) => (v == null ? 'None' : KIND_WORDS[v] || KIND_WORDS[typeToKind(v)] || valueWords(field, v, opts));
    return { ...base, what, old: w(r.before), new: w(r.after) };
  }
  if (field === 'food_kind') return { ...base, what, old: words(r.before, FOOD_KIND_WORDS), new: words(r.after, FOOD_KIND_WORDS) };
  if (field === 'how' || field === 'supply_mode') return { ...base, what, old: words(r.before, HOW_WORDS), new: words(r.after, HOW_WORDS) };
  return { ...base, what };
}

function siteNameOf(siteById, id) {
  if (!id || !siteById) return '';
  if (typeof siteById === 'function') return siteById(id) || '';
  if (siteById instanceof Map) { const s = siteById.get(id); return (typeof s === 'string' ? s : s?.name) || ''; }
  const s = siteById[id];
  return (typeof s === 'string' ? s : s?.name) || '';
}

// ── One row of the Sites tab ─────────────────────────────────────────────────

/**
 * One row of the Sites tab from one site of the login's list, the detail read, and (when given) the
 * live costs of stock_recipe_cost keyed by location_id ({ total, per_yield, missing }).
 * live (5.12.304): whether the database divides a sale by the portions (portionsRule.js; read there
 * when not given). Before 20270129a a sale takes the whole recipe, so the plate is the whole recipe.
 */
export function siteRowModel(site, detail, costs = null, headOfficeTarget = null, live = portionsRuleLive()) {
  const recipe = detail?.recipe || {};
  const id = site?.id ?? site?.location_id ?? null;
  const row = (detail?.sites || []).find((s) => s && s.location_id === id) || null;
  const here = costs && typeof costs.get === 'function' ? costs.get(id) : (costs ? costs[id] : null);
  // 5.12.304: GP is on the plate, the recipe total over the portions it makes (what one sale takes):
  // stock_recipe_cost answers it as plate. A database before 20270129a answers no plate, and a sale
  // there takes the whole recipe, so perPortion (live false) gives the total itself. A dish's daily cost
  // row is the plate on either database, a batch's is the batch, so its plate is worked out.
  const dish = (recipe.kind || 'dish') === 'dish';
  // the daily cost row (and the database's price for target on it) is the plate: a dish, or 1 portion
  // (salePortions: what a sale divides by on this database, 1 before 20270129a)
  const dailyIsPlate = dish || salePortions(recipe.yield_qty, recipe.yield_unit, live) === 1;
  const total = here && here.total != null ? num(here.total) : null;
  const livePlate = here && here.total != null ? (num(here.plate) ?? perPortion(total, recipe.yield_qty, recipe.yield_unit, live)) : null;
  const plate = here && here.total != null ? livePlate
    : dish ? num(row?.cost) : perPortion(num(row?.cost), recipe.yield_qty, recipe.yield_unit, live);
  // Cost here: what one sale takes for a dish, or a batch a POS product sells here; else the batch cost
  const sold = dish || !!row?.menu_item_id;
  const cost = sold ? plate : (here && here.total != null ? total : num(row?.cost));
  const net = num(row?.sale_price_net);
  const gp = plate != null && net != null && net > 0 ? ((net - plate) / net) * 100 : num(row?.gp_pct);
  // 5.12.204: a recipe with no Target GP of its own is judged against the Head office target for this site
  const own = num(recipe.gp_target_pct);
  const target = own ?? num(headOfficeTarget);
  const under = underTarget(gp, target);
  return {
    siteId: id,
    targetFromHeadOffice: own == null && target != null,
    name: site?.name || row?.name || '',
    currency: site?.currency || null,
    on: !!row?.on,
    siteRecipeId: row?.site_recipe_id || null,
    menuItemId: row?.menu_item_id || null,
    menuItemName: row?.menu_item_name || '',
    salePrice: num(row?.sale_price),
    salePriceNet: net,
    cost,
    perYield: here ? num(here.per_yield) : num(row?.cost_per_yield),
    missing: Array.isArray(here?.missing) ? here.missing : [],
    gpPct: gp,
    target,
    under,
    // the recipe's own target: the database's figure (the site's VAT on), as before. A Head office target is
    // not in the database's figure, so it is worked out here the same way (net price, then gross over net).
    // 5.12.304: the database's figure is on the daily cost row, which is the plate only for a dish or a
    // recipe of 1 portion. A batch or prep a POS product sells here with a count yield (20 cookies) has
    // its whole batch cost there, so its price for target is worked out here on the plate, like GP.
    priceForTarget: !under ? null
      : own != null && dailyIsPlate ? (num(row?.price_for_target) ?? priceForTargetGp(plate, target))
        : priceWithVat(priceForTargetGp(plate, target), num(row?.sale_price), net),
    plate,
    wholeBatchSale: !dish && row?.menu_item_id ? wholeBatchSaleWords(recipe, live) : null,
    sold7d: num(row?.sold_7d),
    sales7dNet: num(row?.sales_7d_net),
    how: row?.how || null,
    holds: num(row?.holds),
    why: row?.why_on || '',
    linkedAt: row?.linked_at || null,
    linkRowVersion: row?.link_row_version ?? null,
    needsCheck: !!row?.needs_check,
    checkedByName: row?.checked_by_name || '',
    checkedAt: row?.checked_at || null,
  };
}

/** The Cost at choices of the Ingredients tab: Company average, then every site the recipe is on. */
export function costAtOptions(detail, siteName = null) {
  const out = [{ value: 'avg', label: 'Company average' }];
  for (const s of detail?.sites || []) {
    if (!s || !s.on) continue;
    out.push({ value: s.location_id, label: s.name || (typeof siteName === 'function' ? siteName(s.location_id) : '') || 'Site' });
  }
  return out;
}

/** The first site on in reach (the cost site of the detail read), else the first site named. */
export function costSiteOf(detail, fallback = null) {
  if (detail?.cost_site) return detail.cost_site;
  const on = (detail?.sites || []).find((s) => s && s.on);
  return on?.location_id || (detail?.sites || [])[0]?.location_id || fallback || null;
}

// ── The list ─────────────────────────────────────────────────────────────────

/** The filter boxes as the screen holds them. `site` is 'on:<id>' or 'not:<id>'. */
export const BLANK_FILTERS = Object.freeze({
  kind: '', foodKind: '', site: '',
  belowTarget: false, checkWaiting: false, notLinked: false, local: false, archived: false,
});

/** The chips under the search box, in the mockup's order. */
export const FILTER_CHIPS = Object.freeze([
  { key: 'belowTarget', label: 'Below target' },
  { key: 'checkWaiting', label: 'Check waiting' },
  { key: 'notLinked', label: 'Not linked' },
  { key: 'local', label: 'Local' },
  { key: 'archived', label: 'Archived' },
]);

/** True when any filter box or chip is set. */
export function filtersActive(ui) {
  const f = { ...BLANK_FILTERS, ...(ui || {}) };
  return !!(f.kind || f.foodKind || f.site || f.belowTarget || f.checkWaiting || f.notLinked || f.local || f.archived);
}

/**
 * The screen's filters to stock_recipes_page p_filters (contract 1.7). Only known keys go; nothing
 * set answers null. oneId (the one site view) sets on_at and drops the site box.
 */
export function filtersToServer(ui, oneId = null) {
  const f = { ...BLANK_FILTERS, ...(ui || {}) };
  const out = {};
  if (KIND_WORDS[f.kind]) out.kind = f.kind;
  if (FOOD_KIND_WORDS[f.foodKind]) out.food_kind = f.foodKind;
  if (oneId) out.on_at = oneId;
  else if (typeof f.site === 'string' && f.site.startsWith('on:') && f.site.length > 3) out.on_at = f.site.slice(3);
  else if (typeof f.site === 'string' && f.site.startsWith('not:') && f.site.length > 4) out.not_at = f.site.slice(4);
  if (f.belowTarget) out.below_target = true;
  if (f.checkWaiting) out.check_waiting = true;
  if (f.notLinked) out.not_linked = true;
  if (f.local) out.local = true;
  if (f.archived) out.archived = true;
  return Object.keys(out).length ? out : null;
}

const COLS = Object.freeze({
  name: { key: 'name', label: 'Name' },
  type: { key: 'type', label: 'Type' },
  sold_as: { key: 'sold_as', label: 'Sold as' },
  sites: { key: 'sites', label: 'Sites' },
  cost: { key: 'cost', label: 'Cost (avg)', right: true },
  cost_here: { key: 'cost', label: 'Cost here', right: true },
  price: { key: 'price', label: 'Price', right: true },
  price_here: { key: 'price', label: 'Price here', right: true },
  gp: { key: 'gp', label: 'GP %', right: true },
  target: { key: 'target', label: 'Target', right: true },
  allergens: { key: 'allergens', label: 'Allergens' },
});

/**
 * The columns: company view (Sites, Cost (avg), Price) or one site view (Cost here, Price here).
 * single (5.12.318, a one site company): the same columns as the one site view, named Cost and Price.
 */
export function listColumns({ oneSite = null, single = false } = {}) {
  if (single) return ['name', 'type', 'sold_as', 'cost', 'price', 'gp', 'target', 'allergens'].map((k) => ({ ...COLS[k], ...(k === 'cost' ? { label: 'Cost' } : {}) }));
  const keys = oneSite
    ? ['name', 'type', 'sold_as', 'cost_here', 'price_here', 'gp', 'target', 'allergens']
    : ['name', 'type', 'sold_as', 'sites', 'cost', 'price', 'gp', 'target', 'allergens'];
  return keys.map((k) => ({ ...COLS[k] }));
}

/** The row's site figures at one site (the one site view), or null. */
export function siteFiguresOf(row, siteId) {
  return (row?.sites || []).find((s) => s && s.location_id === siteId) || null;
}

/** The Type cell: the food kind, with the kind when it is not a dish ('Drink', 'Food · Batch'). */
export function typeCell(row) {
  const parts = [];
  if (FOOD_KIND_WORDS[row?.food_kind]) parts.push(FOOD_KIND_WORDS[row.food_kind]);
  if (row?.kind && row.kind !== 'dish') parts.push(KIND_WORDS[row.kind] || row.kind);
  return parts.join(' · ');
}

/** 'Sold as': the till product names, 'Not linked yet' when none. */
export function soldAsWords(row) {
  const names = [...new Set((row?.sold_as || []).filter(Boolean))];
  return names.length ? names.join(', ') : '';
}

/** The CSV of the list: every figure a column. scope: { sites, siteById, single (one site: no Sites column, Cost, Price, GP %) }. */
export function exportRows(rows, scope = {}) {
  const sites = scope.sites || [];
  const scopeIds = sites.map((s) => s.id);
  const siteById = scope.siteById || new Map(sites.map((s) => [s.id, s]));
  const headers = [
    { key: 'name', label: 'Name' }, { key: 'kind', label: 'Kind' }, { key: 'type', label: 'Type' }, { key: 'sold_as', label: 'Sold as' },
    { key: 'sites', label: 'Sites' }, { key: 'cost_avg', label: 'Cost (avg)' }, { key: 'price_low', label: 'Price low' },
    { key: 'price_high', label: 'Price high' }, { key: 'gp_low', label: 'GP low %' }, { key: 'gp_high', label: 'GP high %' },
    { key: 'target', label: 'Target GP %' }, { key: 'below', label: 'Below target' }, { key: 'allergens', label: 'Allergens' },
  ];
  const out = (rows || []).map((r) => ({
    name: r.name || '',
    kind: KIND_WORDS[r.kind] || '',
    type: FOOD_KIND_WORDS[r.food_kind] || '',
    sold_as: (r.sold_as || []).join('; '),
    sites: sitesCell({ onIds: (r.sites || []).filter((s) => s.on).map((s) => s.location_id), scopeIds, siteById, localId: r.local_location_id }),
    cost_avg: num(r.cost_avg) == null ? '' : String(round(num(r.cost_avg), 4)),
    price_low: num(r.price_low) == null ? '' : String(round(num(r.price_low), 2)),
    price_high: num(r.price_high) == null ? '' : String(round(num(r.price_high), 2)),
    gp_low: num(r.gp_low) == null ? '' : String(round(num(r.gp_low), 1)),
    gp_high: num(r.gp_high) == null ? '' : String(round(num(r.gp_high), 1)),
    target: num(r.gp_target_pct) == null ? '' : String(round(num(r.gp_target_pct), 1)),
    below: belowTarget(r) ? 'Yes' : '',
    allergens: allergenWords(r.allergens),
  }));
  if (!scope.single) return { headers, rows: out };
  const one = { cost_avg: 'Cost', price_low: 'Price', gp_low: 'GP %' };
  return { headers: headers.filter((h) => !['sites', 'price_high', 'gp_high'].includes(h.key)).map((h) => (one[h.key] ? { ...h, label: one[h.key] } : h)), rows: out };
}

/** The export file name: 'recipes-2026-10-21.csv'. */
export const exportFileName = (todayIso) => `recipes-${String(todayIso || '').slice(0, 10) || 'export'}.csv`;

// ── Details and create ───────────────────────────────────────────────────────

const strOrEmpty = (v) => (v == null ? '' : String(v));

/**
 * 5.12.304: the Details form after its Kind box changes. A batch or prep made a dish keeps the portions
 * its yield makes (20 each: 20 portions, 10 l: 1), as a count. While the database does not divide a sale
 * by the portions yet (live false, portionsRule.js) the Portions box waits, so the new dish is 1 portion:
 * nothing it cannot show as editable is saved.
 */
export function withKind(draft, kind, live = true) {
  const d = draft || detailsDraft(null);
  if (kind !== 'dish' || d.kind === 'dish') return { ...d, kind };
  return { ...d, kind, yield_qty: live ? String(round(recipePortions(d.yield_qty, d.yield_unit), 4)) : '1', yield_unit: 'each' };
}

/** The Details form from a company recipe row (or nothing: a new recipe). */
export function detailsDraft(recipe) {
  const r = recipe || {};
  const dish = (KIND_WORDS[r.kind] ? r.kind : 'dish') === 'dish';
  return {
    name: r.name || '',
    kind: KIND_WORDS[r.kind] ? r.kind : 'dish',
    food_kind: FOOD_KIND_WORDS[r.food_kind] ? r.food_kind : (r.id ? '' : 'food'),
    meal_food_pct: strOrEmpty(r.meal_food_pct),
    output_item_id: r.output_item_id || null,
    output_item_name: r.output_item_name || '',
    // 5.12.304: a dish shows the portions it makes (what a sale divides by), always as each
    yield_qty: dish ? String(round(dishPortions(r), 4)) : (r.yield_qty == null ? '1' : String(r.yield_qty)),
    yield_unit: dish ? 'each' : (r.yield_unit || 'each'),
    portion_weight_g: strOrEmpty(r.portion_weight_g),
    cooking_yield_pct: strOrEmpty(r.cooking_yield_pct),
    wastage_pct: r.wastage_pct == null ? '0' : String(r.wastage_pct),
    shelf_life_days: strOrEmpty(r.shelf_life_days),
    gp_target_pct: strOrEmpty(r.gp_target_pct),
    msm_product_id: r.msm_product_id || null,
    photo: r.photo || '',
    method: r.method || '',
  };
}

const PCT = (label) => (v) => {
  const n = num(v);
  if (n == null) return null;
  if (n < 0 || n > 100) return `${label} is a number from 0 to 100.`;
  return null;
};

/**
 * The Details form cleaned into the save function's keys: name, recipe_type (the kind as MENU, BATCH
 * or PREP), food_kind, meal_food_pct, output_item_id, yield_qty, yield_unit, portion_weight_g,
 * cooking_yield_pct, wastage_pct, shelf_life_days, gp_target_pct, msm_product_id, photo, method.
 * Answer { fields, error }: error is the plain words when a field cannot be saved as typed.
 */
export function recipeFields(draft) {
  const d = draft || {};
  const name = text(d.name);
  if (!name) return { fields: null, error: 'Give the recipe a name.' };
  const kind = KIND_WORDS[d.kind] ? d.kind : 'dish';
  if (kind !== 'dish' && !d.output_item_id) return { fields: null, error: 'Choose the made item this batch produces.' };
  const yieldQty = num(d.yield_qty);
  // 5.12.304: a dish's Yield is the portions it makes, a count; a batch or prep keeps its own unit
  if (yieldQty == null || yieldQty <= 0) return { fields: null, error: kind === 'dish' ? 'Portions is a number above 0.' : 'Yield is a number above 0.' };
  for (const [k, label] of [['meal_food_pct', 'Food %'], ['cooking_yield_pct', 'Cooking yield'], ['wastage_pct', activeText('[[Wastage]]')], ['gp_target_pct', 'Target GP']]) {
    const e = PCT(label)(d[k]);
    if (e) return { fields: null, error: e };
  }
  const pw = num(d.portion_weight_g);
  if (pw != null && pw < 0) return { fields: null, error: 'Portion weight is 0 or more.' };
  let shelf = null;
  if (String(d.shelf_life_days ?? '').trim() !== '') {
    const n = Number(d.shelf_life_days);
    if (!Number.isInteger(n) || n < 0) return { fields: null, error: 'Shelf life is a whole number of days.' };
    shelf = n;
  }
  const fields = {
    name,
    recipe_type: kindToType(kind),
    food_kind: FOOD_KIND_WORDS[d.food_kind] ? d.food_kind : null,
    meal_food_pct: d.food_kind === 'meal_deal' ? num(d.meal_food_pct) : null,
    output_item_id: kind === 'dish' ? null : d.output_item_id,
    yield_qty: yieldQty,
    yield_unit: kind === 'dish' ? 'each' : (text(d.yield_unit) || 'each'),
    portion_weight_g: pw,
    cooking_yield_pct: num(d.cooking_yield_pct),
    wastage_pct: num(d.wastage_pct) ?? 0,
    shelf_life_days: shelf,
    gp_target_pct: num(d.gp_target_pct),
    msm_product_id: d.msm_product_id || null,
    photo: text(d.photo),
    method: text(d.method),
  };
  return { fields, error: null };
}

const sameField = (a, b) => {
  if (a == null && b == null) return true;
  if (a == null || b == null) return false;
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  return String(a) === String(b);
};

/**
 * What the Details Save sends: only the fields that differ from the recipe as loaded. A kind change
 * from dish to batch or prep needs the made item; back to dish clears it (the server's rule).
 * Answer { patch, error }.
 */
export function detailsPatch(draft, recipe) {
  const { fields, error } = recipeFields(draft);
  if (error) return { patch: null, error };
  const before = recipeFields({ ...detailsDraft(recipe), name: recipe?.name || '(none)' }).fields || {};
  const patch = {};
  for (const k of Object.keys(fields)) {
    if (k === 'output_item_id' && fields.recipe_type === 'MENU' && before.output_item_id == null) continue;
    if (!sameField(fields[k], before[k])) patch[k] = fields[k];
  }
  // a kind change always travels with the made item, so the server reads both together
  if (patch.recipe_type && fields.recipe_type !== 'MENU' && !('output_item_id' in patch)) patch.output_item_id = fields.output_item_id;
  // 5.12.304: new portions on a dish saved in another unit (2 dozen, 4 kg) go with each, so the number
  // typed is the number a sale divides by
  if (fields.recipe_type === 'MENU' && 'yield_qty' in patch && !('yield_unit' in patch) && (text(recipe?.yield_unit) || 'each').toLowerCase() !== 'each') patch.yield_unit = 'each';
  return { patch, error: null };
}

/** The fields of a copy: the same recipe named '<name> (copy)' (or as typed), no menu product. */
export function cloneFields(detail, name) {
  const r = detail?.recipe || {};
  const draft = detailsDraft(r);
  draft.name = text(name) || `${r.name || 'Recipe'} (copy)`;
  draft.msm_product_id = null;
  const { fields } = recipeFields(draft);
  return fields;
}

/** The sites a Clone or a new recipe starts at: [{ location_id, on: true, menu_item_id: null }]. */
export function sitesArg(ids) {
  return [...new Set((ids || []).filter((id) => typeof id === 'string' && UUID.test(id)))].map((id) => ({ location_id: id, on: true, menu_item_id: null }));
}

// ── Make sizes and swap ──────────────────────────────────────────────────────

/** The sizes rows cleaned: [{ name, factor }], at most 10. Answer { sizes, error }. */
export function sizesPlan(rows) {
  const list = (rows || []).map((r) => ({ name: text(r?.name), factor: num(r?.factor) })).filter((r) => r.name || r.factor != null);
  if (!list.length) return { sizes: null, error: 'Add at least one size.' };
  if (list.length > 10) return { sizes: null, error: 'Make up to 10 sizes at a time.' };
  for (const r of list) {
    if (!r.name) return { sizes: null, error: 'Give every size a name.' };
    if (r.factor == null || r.factor <= 0) return { sizes: null, error: `The factor of ${r.name} is a number above 0.` };
  }
  const names = new Set();
  for (const r of list) {
    const k = r.name.toLowerCase();
    if (names.has(k)) return { sizes: null, error: `Two sizes are named ${r.name}.` };
    names.add(k);
  }
  return { sizes: list, error: null };
}

/** '<n> sizes made.' */
export function sizesMadeWords(n) {
  const k = Number(n) || 0;
  return `${k} size${k === 1 ? '' : 's'} made.`;
}

/**
 * The Swap an ingredient form as stock_swap_ingredient p_spec. form: { mode, fromItemId, toItemId,
 * scope ('all' | 'chosen'), recipeIds, amountHow ('qty' | 'factor'), qty, unit, factor }.
 * Answer { spec, error }.
 */
export function swapSpec(form) {
  const f = form || {};
  if (!f.fromItemId) return { spec: null, error: 'Pick the ingredient to change.' };
  const recipeIds = f.scope === 'chosen' ? [...new Set((f.recipeIds || []).filter(Boolean))] : null;
  if (f.scope === 'chosen' && !recipeIds.length) return { spec: null, error: 'Check at least one recipe, or choose Every recipe using it.' };
  if (f.mode === 'amount') {
    if (f.amountHow === 'factor') {
      const factor = num(f.factor);
      if (factor == null || factor <= 0) return { spec: null, error: 'The factor is a number above 0.' };
      return { spec: { mode: 'amount', from_item_id: f.fromItemId, recipe_ids: recipeIds, factor }, error: null };
    }
    const qty = num(f.qty);
    const unit = text(f.unit);
    if (qty == null || qty <= 0) return { spec: null, error: 'The amount is a number above 0.' };
    if (!unit) return { spec: null, error: 'Pick a unit.' };
    return { spec: { mode: 'amount', from_item_id: f.fromItemId, recipe_ids: recipeIds, qty, unit }, error: null };
  }
  if (!f.toItemId) return { spec: null, error: 'Pick the ingredient to swap in.' };
  if (f.toItemId === f.fromItemId) return { spec: null, error: 'Pick two different ingredients.' };
  return { spec: { mode: 'swap', from_item_id: f.fromItemId, to_item_id: f.toItemId, recipe_ids: recipeIds }, error: null };
}

/** A line of the swap preview in words: '30 ml Whole milk'. */
export function lineWords(line) {
  if (!line) return '';
  const q = num(line.qty);
  return [q == null ? '' : String(round(q, 3)), line.unit || '', line.name || ''].filter(Boolean).join(' ');
}
