// supabase/functions/_shared/msmPlan.js
//
// MULTI SITE MENU (17 Oct 2026, v5.11.75): THE PLANNER. Given the central menu (as it stands
// once a change set is applied), the list of what that set touched, and ONE venue's rows as the
// database holds them, it works out exactly which venue rows to write, and the venue as it will
// look afterwards. Pure: the screen previews with it, the msm-publish function publishes with
// it, and src/lib/msm/msmPlan.test.js and msmGroups.test.js prove the rules below.
//
// THE RULES (design 1.3 to 1.11 and the design review)
//   * Only what a change touched is written. A central field the set did not touch is never
//     written, so a venue's button order, print centre, tier prices and the rest stay as they are.
//     And only columns whose value really differs: an import with no changes plans zero writes.
//   * Values come from central state at run time; the set only says which fields to touch.
//   * Ids never change: an existing venue row is updated in place by its own id. New rows get
//     <base>_<last 8 of the venue id> (msmModel.js).
//   * A kept venue value (msm_product_sites.kept) is never written at that site, unless a change
//     clears it there ("Use the group's").
//   * Tax maps by name and rate, then by the only venue rate with that percent, else a blocking
//     problem. Never a foreign id (the 27 Sep tax lesson).
//   * A category is created at a site the first time a product needs it there (parents first),
//     with its menu link. Removing a category takes it OFF the venue menu (menu_id cleared, link
//     removed); it is never deleted. A category a venue emptied or deleted by hand is never
//     filled or re-added unless a change says so (the 29 Sep hand removed category lesson).
//   * A NEW venue category must be sent to a printer or KDS: through a parent that routes, or
//     by "Send like <category>" (route_like_id), which adds it to every centre that takes that
//     category. Otherwise it is a blocking problem (review blocker 1: a till has no fallback).
//   * Venue products that are not in the central menu are left alone, always.
//   * pricing is written as a patch of base and channel keys only; pricing.menus is never touched.
//
// ROUND 2 (option groups, sub items, VAT per order type)
//   * An option group is written IN PLACE by the venue's own group id. Its name and rules only when
//     a change touched them (and the site does not keep its own). Its options ONE BY ONE, matched
//     by the venue option id (msm_modifier_option_sites.venue_option_id): a patch of only the keys a
//     change touched (a price change writes only the price), an add with the place it goes, or a
//     leave out when the option is off at that site. Options the Multi site menu does not know (added at
//     the venue) stay exactly where they are. Turning an option back on puts back the SAME id.
//   * A new option id is `opt-msm-<12 hex>`, recorded centrally in the same transaction
//     (writes.maps.options); an entry that already carries that id is adopted, never doubled.
//   * No option site row means "off at that site".
//   * An option on at a site whose sub item is not there: the sub item is added there in the same
//     write, as an option only sub item (type subitem, not sold on its own, hidden everywhere), and
//     recorded centrally (writes.maps.items). Never a missing or foreign item id.
//   * "Then ask" (subGroupId) is mapped to that site's own group, created first when it lacks it;
//     a loop is blocking.
//   * A group removed from the Multi site menu is NEVER deleted at a venue: it is taken off the group
//     menu's products there. A site's own products that use it keep it (and are listed).
//   * The round 1 rule "an option's price follows its sub item" is GONE (it would have rewritten 357
//     live option prices). Option prices are set on the option.
//   * VAT per order type: only the four keys (dine-in, takeaway, delivery, bar), one by one, as a
//     patch the database applies to the row it locked; every other key and every explicit null the
//     site has stays as it is (msmTax.js). A tax profile that is still a generated copy of the
//     item's own rate is cleared (it hid the order type VAT), and can be put back later; a real
//     profile blocks, in words.
//
// 17 OCT RECHECK
//   * A size takes the same four keys as its product's row at that site, exactly as Menu Manager
//     cascades taxOverrides to every size (store/index.js): online cart lines, QR checkout and
//     delivery platform orders read the SIZE row's own keys. A size that keeps its own key (kept
//     tax_overrides) keeps it. A new size gets its product's keys.
//   * No price (kept no_price): a site whose row has no Standard price keeps none. Publish never
//     writes pricing.base there until a change sets a price for it at that site; a change that puts
//     no_price back (Undo) writes "no price" again. A product priced by its sizes never gets a
//     Standard price written into an existing row (its sizes carry the price).
//   * A product turned on at a site (or a new product) whose venue id is already a row there is the
//     site's OWN product: taking it over would write the group's values into it and Undo would then
//     turn it off. Blocked, in words; Bring it in (Sites tab) links it on purpose, and its product
//     site create carries the site's kept values (even none), which is how the planner knows.

import {
  PUBLISHED_CHANNELS, ORDER_TYPE_TAX_KEYS, PRODUCT_COLUMN, has, sameValue, samePrice,
  newCategoryId, newMenuId, newGroupId, longCategoryId, longMenuId, longGroupId, newOptionId, longOptionId,
  newItemId, freeId, money2, toPence, KEPT_COLUMNS, pctText, NO_PRICE, keepsNoPrice, pricedBySizes, normName,
  fullProductName, realName,
} from './msmModel.js';
import { newChains, chainWords, NESTED_WORDS } from './nestedGroups.js';
import { MAIN_MENU, MAIN_MENU_WORDS, allExtraMenus, menuKeysOf, extraMenuAt, extraVenueMenuId, longExtraVenueMenuId } from './msmMenus.js';
import { mapRateDescriptor, effectiveTaxByType, venueProfileIsMirror, TAX_KEY_LABEL } from './msmTax.js';
import { notSoldAs, withNotSoldAs, sameSoldAs, soldAsSummary, notShownOn, withNotShownOn, applyNotShownOn, holdsNotShownOn, shownOnSummary } from './soldAs.js';
// 5.12.124: a Combo's steps (the same rules the POS and the site's Menu Manager read: _shared/combo.js
// is src/lib/combo.js, pinned identical by src/lib/comboCopies.test.js).
import { COMBO_TYPE, comboStepsOf, comboColumnValue, comboProductIds, mapStepProducts, stepsSummary } from './combo.js';

const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const listOf = (v) => (Array.isArray(v) ? v : []);
const TRIMMED_TEXT = new Set(['name', 'menu_name', 'receipt_name', 'kitchen_name', 'label']);
/** Two names that differ only by spaces at either end. */
export const sameText = (a, b) => typeof a === 'string' && typeof b === 'string' && a.trim() === b.trim();
const gidOf = (a) => (typeof a === 'string' ? a : a && typeof a === 'object' ? (a.groupId ?? a.id ?? null) : null);

// ── The touched list, from a change set's msm_changes rows ──────────────────

/**
 * Normalise a set's changes into what the planner needs:
 *   { menu: Set(fields), sitesCreated: Set(loc), categories: Map(id -> {op, fields}),
 *     products: Map(id -> {op, fields}), productSites: Map(`${id}|${loc}` -> {op, fields, keptCleared}),
 *     groups, groupSites, options, optionSites (the same shapes, round 2) }
 * keptCleared holds the kept keys a change took away ("Use the group's"); for a product site's kept
 * tax_overrides it also holds `tax_overrides:<key>` for each order type key given back.
 */
export function touchedFromChanges(changes) {
  const t = {
    menu: new Set(), sitesCreated: new Set(), categories: new Map(), products: new Map(), productSites: new Map(),
    groups: new Map(), groupSites: new Map(), options: new Map(), optionSites: new Map(),
  };
  const merge = (map, key, op, fields, extra = {}) => {
    const cur = map.get(key) || { op: null, fields: new Set(), keptCleared: new Set(), keptAdded: new Set() };
    // create wins over update; remove wins over everything after it
    if (op === 'create' || op === 'remove' || !cur.op) cur.op = op === 'update' && cur.op ? cur.op : op;
    for (const f of fields) cur.fields.add(f);
    for (const k of extra.keptCleared || []) cur.keptCleared.add(k);
    for (const k of extra.keptAdded || []) cur.keptAdded.add(k);
    // The order type price keys a change really moved (null = not known: every key is written).
    if (has(extra, 'channelKeys')) {
      if (extra.channelKeys === null || cur.channelKeys === null) cur.channelKeys = null;
      else { cur.channelKeys = cur.channelKeys || new Set(); for (const k of extra.channelKeys) cur.channelKeys.add(k); }
    }
    // 5.12.120: the same for a product's group prices (default_channels), so a publish knows when
    // the group's DELIVERY price itself was changed or taken away.
    if (has(extra, 'defaultChannelKeys')) {
      if (extra.defaultChannelKeys === null || cur.defaultChannelKeys === null) cur.defaultChannelKeys = null;
      else { cur.defaultChannelKeys = cur.defaultChannelKeys || new Set(); for (const k of extra.defaultChannelKeys) cur.defaultChannelKeys.add(k); }
    }
    map.set(key, cur);
  };
  // A product site's channel_prices change: only the keys whose value differs between the staged
  // before and after (Keep or Put back on Takeaway never rewrites a separate Eat in drift). With no
  // before, every key (the old rule).
  const channelKeysOf = (c, after, field = 'channel_prices') => {
    if (!has(after, field)) return undefined;
    if (!c.before || typeof c.before !== 'object' || !has(c.before, field)) return null;
    const b = c.before[field] && typeof c.before[field] === 'object' ? c.before[field] : {};
    const a = after[field] && typeof after[field] === 'object' ? after[field] : {};
    const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
    // A site's prices: as before. A product's group prices (5.12.120): a key that is not there and
    // a key set to nothing are the same price, none.
    if (field === 'default_channels') return [...keys].filter((k) => !samePrice(a[k] ?? null, b[k] ?? null));
    return [...keys].filter((k) => has(a, k) !== has(b, k) || !samePrice(a[k], b[k]));
  };
  const clearedOf = (c, after) => {
    if (!has(after, 'kept')) return [];
    const was = (c.before && c.before.kept) || {};
    const now = after.kept || {};
    const out = Object.keys(was).filter((k) => !has(now, k));
    // tax_overrides is kept per order type key
    const wt = was.tax_overrides && typeof was.tax_overrides === 'object' ? was.tax_overrides : null;
    if (wt) {
      const nt = now.tax_overrides && typeof now.tax_overrides === 'object' ? now.tax_overrides : {};
      for (const k of Object.keys(wt)) if (!has(nt, k)) out.push(`tax_overrides:${k}`);
    }
    return out;
  };
  // The kept keys a change PUT (back): only no_price matters to the planner (Undo of a price set on
  // a site that had none writes "no price" again). A create adds nothing: the row is new to the
  // Multi site menu, so what the site keeps is already what the venue holds.
  const addedOf = (c, after) => {
    if (c.op === 'create' || !has(after, 'kept')) return [];
    const was = (c.before && c.before.kept) || {};
    const now = after.kept || {};
    return Object.keys(now).filter((k) => !has(was, k));
  };
  for (const c of listOf(changes)) {
    if (!c) continue;
    const after = c.after && typeof c.after === 'object' ? c.after : {};
    const fields = Object.keys(after);
    if (c.target === 'menu') fields.forEach((f) => t.menu.add(f));
    else if (c.target === 'menu_site' && c.op === 'create') t.sitesCreated.add(c.location_id);
    else if (c.target === 'category') merge(t.categories, c.entity_id, c.op, fields);
    else if (c.target === 'product') {
      const dk = c.op === 'update' ? channelKeysOf(c, after, 'default_channels') : undefined;
      merge(t.products, c.entity_id, c.op, fields, dk === undefined ? {} : { defaultChannelKeys: dk });
    }
    else if (c.target === 'product_site') {
      const ck = channelKeysOf(c, after);
      merge(t.productSites, `${c.entity_id}|${c.location_id}`, c.op, fields, { keptCleared: clearedOf(c, after), keptAdded: addedOf(c, after), ...(ck === undefined ? {} : { channelKeys: ck }) });
    }
    else if (c.target === 'modifier_group') merge(t.groups, c.entity_id, c.op, fields);
    else if (c.target === 'modifier_group_site') merge(t.groupSites, `${c.entity_id}|${c.location_id}`, c.op, fields, { keptCleared: clearedOf(c, after) });
    else if (c.target === 'modifier_option') merge(t.options, c.entity_id, c.op, fields);
    else if (c.target === 'modifier_option_site') merge(t.optionSites, `${c.entity_id}|${c.location_id}`, c.op, fields, { keptCleared: clearedOf(c, after) });
  }
  return t;
}

// ── Routing helpers (the same rule as src/lib/productionRouting.js centresForCategory) ──

function categoryChain(catId, parentOf) {
  const chain = [];
  const seen = new Set();
  let cur = catId;
  while (cur && !seen.has(cur) && chain.length < 25) { chain.push(cur); seen.add(cur); cur = parentOf.get(cur) || null; }
  return chain;
}

export function centresFor(catId, routingRow, parentOf) {
  const centres = listOf(routingRow?.centres).filter(Boolean);
  const routing = routingRow?.routing || {};
  const chain = categoryChain(catId, parentOf);
  for (let k = 0; k < chain.length; k++) {
    const takers = centres.filter((c) => listOf(routing[c.id]?.assignedCategories).includes(chain[k]));
    if (!takers.length) continue;
    const below = chain.slice(0, k);
    return takers.filter((c) => !below.some((b) => listOf(routing[c.id]?.excludedCategories).includes(b))).map((c) => c.id);
  }
  return [];
}

// ── Tax by name and rate (design 1.3, never a foreign id) ───────────────────

export function mapTaxRate(product, taxRates) {
  const name = product?.tax_rate_name;
  const pct = product?.tax_rate_percent;
  if ((name == null || name === '') && (pct == null || pct === '')) return { id: null, ok: true };
  return mapRateDescriptor({ name, percent: pct == null || pct === '' ? null : Number(pct) }, taxRates);
}

// ── The options of a central group ──────────────────────────────────────────

/**
 * A group's options as rows, in order. A group imported before round 2 that has no option rows yet
 * (its options only in the old jsonb, before the one time refresh) gives in memory rows from that
 * jsonb, on at every site with their own ids, so a new site still gets them as round 1 did.
 * Returns { rows, legacy }.
 */
export function groupOptionRows(group, optionRows) {
  const rows = listOf(optionRows).filter((o) => o && o.group_id === group?.id)
    .sort((a, b) => (Number(a.sort_order ?? 0) - Number(b.sort_order ?? 0)) || String(a.id).localeCompare(String(b.id)));
  if (rows.length || !listOf(group?.options).length) return { rows, legacy: false };
  return {
    legacy: true,
    rows: listOf(group.options).filter(Boolean).map((o, i) => ({
      id: `legacy:${group.id}:${i}`, group_id: group.id, name: o.name ?? 'Option', price: o.price ?? 0,
      product_id: o.productId || null, sub_group_id: null, sort_order: i, archived: false,
      _legacyVenueId: o.id ?? null,
    })),
  };
}

/** Does a central menu still need the one time option group refresh (groups with jsonb options only)? */
export function groupsNeedRefresh(central) {
  if (central?.menu && central.menu.refreshed_at) return false;
  return listOf(central?.groups).some((g) => g && !g.archived && groupOptionRows(g, central?.options).legacy);
}

// ── The planner ─────────────────────────────────────────────────────────────

/**
 * Plan one venue.
 *   central    { menu, sites, categories, catSites, groups, groupSites, options, optionSites,
 *                products, productSites } (central state with the set applied; *Sites rows carry
 *                location_id)
 *   touched    touchedFromChanges(changes), or the raw changes array
 *   locationId the venue
 *   orgId      the company (new venue rows carry it)
 *   venue      readVenueRaw(...) or the same shape: { menus, categories, items, links, groups,
 *              taxRates, taxProfiles, taxProfileLines, printRouting }
 * Returns { locationId, writes, applied, lines, problems, counts, newCategories, empty, ... }.
 *   writes    what public.msm_apply_site writes (see 20261017c for the contract)
 *   applied   the venue rows with the writes applied (for the push snapshot and the health check)
 *   lines     one per written value: { table, id, column, before, after, productId?, categoryId?, groupId? }
 *   problems  raw facts for msmHealth.js: { code, level, words, productId?, categoryId?, groupId? }
 */
// 15 Dec 2026: the name rule (src/lib/menuRules.js rule 12, inline so this file stays import free;
// msmPlanNames.test.js pins the two agree). Venue rows, snake_case.
export const itemNameKey = (r) => String((r && (r.menu_name || r.name)) || '').trim().toLowerCase();
export const inItemNameRule = (r) => !!r && r.archived !== true && !r.parent_id && (r.type || 'simple') !== 'spacer';
// A column write that gives a row a new name (not only a new case or spaces), or brings it into
// the rule: an archived row back on, a size made a product, a spacer made an item.
function entersNameRule(row, column, value) {
  if (column === 'name' || column === 'menu_name') return itemNameKey({ ...row, [column]: value }) !== itemNameKey(row);
  if (column === 'archived') return row.archived === true && value !== true;
  if (column === 'parent_id') return !!row.parent_id && !value;
  if (column === 'type') return (row.type || 'simple') === 'spacer' && value !== 'spacer';
  return false;
}

export function planSite({ central, touched, locationId: loc, orgId = null, venue, healMenus = false }) {
  const T0 = touched instanceof Map || (touched && touched.products instanceof Map) ? touched : touchedFromChanges(touched);
  const T = { groups: new Map(), groupSites: new Map(), options: new Map(), optionSites: new Map(), ...T0 };
  const C = central || {};
  const V = venue || {};
  const problems = [];
  const lines = [];
  const problem = (code, level, words, extra = {}) => problems.push({ code, level, words, location: loc, ...extra });

  // Central indexes for this site.
  const site = listOf(C.sites).find((s) => s.location_id === loc) || null;
  const catById = new Map(listOf(C.categories).map((c) => [c.id, c]));
  const parentCategoryOf = (p) => (p?.parent_product_id ? productById.get(p.parent_product_id)?.category_id || null : null);
  const catSite = new Map(listOf(C.catSites).filter((r) => r.location_id === loc).map((r) => [r.category_id, r]));
  const groupById = new Map(listOf(C.groups).map((g) => [g.id, g]));
  const groupSite = new Map(listOf(C.groupSites).filter((r) => r.location_id === loc).map((r) => [r.group_id, r]));
  const optionById = new Map(listOf(C.options).map((o) => [o.id, o]));
  const osBy = new Map(listOf(C.optionSites).filter((r) => r.location_id === loc).map((r) => [r.option_id, r]));
  const productById = new Map(listOf(C.products).map((p) => [p.id, p]));
  // 5.12.189: a variant is named with its product in every message: "Cinnamon Roll Latte (XL Boy)", never "XL Boy".
  const pname = (x) => fullProductName(x, productById);
  const psBy = new Map(listOf(C.productSites).filter((r) => r.location_id === loc).map((r) => [r.product_id, r]));
  const optionRowsCache = new Map();
  const optionsOf = (g) => { if (!optionRowsCache.has(g.id)) optionRowsCache.set(g.id, groupOptionRows(g, C.options)); return optionRowsCache.get(g.id); };

  // The venue as it will be (applied), indexed.
  const applied = {
    menus: clone(listOf(V.menus)), categories: clone(listOf(V.categories)), items: clone(listOf(V.items)),
    links: clone(listOf(V.links)), groups: clone(listOf(V.groups)), printRouting: clone(V.printRouting || null),
    taxRates: listOf(V.taxRates),
  };
  const menuById = new Map(applied.menus.map((m) => [m.id, m]));
  const vCatById = new Map(applied.categories.map((c) => [c.id, c]));
  const vItemById = new Map(applied.items.map((i) => [i.id, i]));
  const vGroupById = new Map(applied.groups.map((g) => [g.id, g]));

  const W = {
    menus: { insert: [], update: [] }, categories: { insert: [], update: [] }, items: { insert: [], update: [] },
    links: { insert: [], delete: [] }, groups: { insert: [], update: [] }, routing: [],
    maps: { categories: [], groups: [], menu_site: null, options: [], items: [] },
  };
  const upd = { menus: new Map(), categories: new Map(), items: new Map() };
  const groupUpd = new Map();               // venue group id -> { id, set, options: [ops] }
  const insertedItems = new Set();
  const writtenItems = new Set();
  const nameTouched = new Set();            // 15 Dec 2026: rows this plan renames or brings into the name rule (step 9)
  const writtenGroups = new Set();
  const newCategories = [];
  const adoptedCategories = [];             // 5.12.102: group categories mapped to the site's own (declared here: finish() can run early)
  // 5.12.122: finish() can run early (a site with no menu, or whose linked menu was deleted at the
  // site), before the other menus below are read. It must never reach for them then: it threw
  // "Cannot access 'managedMenuIds' before initialization" and took the whole screen down.
  let menusRead = false;

  const setCol = (table, row, column, value, meta = {}) => {
    if (sameValue(row[column], value)) return false;
    // A name that differs only by spaces at either end is the same name (the import's database
    // function trims names as it saves them, so the saved Multi site menu and the venue would otherwise
    // differ by a space and every publish touching a name would rewrite it: 17 Oct rehearsal).
    if (TRIMMED_TEXT.has(column) && sameText(row[column], value)) return false;
    const map = upd[table];
    const u = map.get(row.id) || { id: row.id, set: {} };
    u.set[column] = value;
    map.set(row.id, u);
    lines.push({ table, id: row.id, column, before: clone(row[column]), after: clone(value), ...meta });
    if (table === 'items' && entersNameRule(row, column, value)) nameTouched.add(row.id);
    row[column] = clone(value);
    if (table === 'items') writtenItems.add(row.id);
    return true;
  };
  const setPrice = (row, key, value, meta = {}) => {
    const cur = row.pricing && typeof row.pricing === 'object' ? row.pricing : {};
    if (samePrice(cur[key], value)) return false;
    const map = upd.items;
    const u = map.get(row.id) || { id: row.id, set: {} };
    u.pricing = u.pricing || {};
    u.pricing[key] = value == null ? null : Number(value);
    map.set(row.id, u);
    lines.push({ table: 'items', id: row.id, column: `pricing.${key}`, before: cur[key] ?? null, after: value == null ? null : Number(value), ...meta });
    row.pricing = { ...cur, [key]: value == null ? null : Number(value) };
    writtenItems.add(row.id);
    return true;
  };
  // One order type VAT key, as a patch: a rate id to set, or undefined to take the key away.
  const setTaxKey = (row, key, value, meta = {}) => {
    const cur = row.tax_overrides && typeof row.tax_overrides === 'object' ? row.tax_overrides : {};
    if (value === undefined ? !has(cur, key) : (has(cur, key) && cur[key] === value)) return false;
    const u = upd.items.get(row.id) || { id: row.id, set: {} };
    u.tax_overrides = u.tax_overrides || { set: {}, remove: [] };
    if (value === undefined) { delete u.tax_overrides.set[key]; if (!u.tax_overrides.remove.includes(key)) u.tax_overrides.remove.push(key); }
    else { u.tax_overrides.set[key] = value; u.tax_overrides.remove = u.tax_overrides.remove.filter((k) => k !== key); }
    upd.items.set(row.id, u);
    lines.push({ table: 'items', id: row.id, column: `tax_overrides.${key}`, before: has(cur, key) ? cur[key] : undefined, after: value, ...meta });
    const next = { ...cur };
    if (value === undefined) delete next[key]; else next[key] = value;
    row.tax_overrides = next;
    writtenItems.add(row.id);
    return true;
  };

  // ── 1. The venue menu this central menu writes into ───────────────────────
  let venueMenuId = site?.venue_menu_id || null;
  if (!site) {
    return finish(true);
  }
  if (!venueMenuId || !menuById.has(venueMenuId)) {
    if (!T.sitesCreated.has(loc)) {
      problem('no_venue_menu', 'block', venueMenuId
        // 5.12.130: Menu details, Sites can now set a site's main menu (msm_set_site_menu).
        ? 'This site\'s main menu, the one the Multi site menu writes into, was deleted at the site, so nothing is written here. Pick its main menu in Menu details, Sites, then publish again. The other sites still publish.'
        // A site added whose first publish did not finish (Sites refuses to add it again).
        : 'This site was added to the Multi site menu, but the publish that adds it did not finish. Fix what that publish said, then press Retry on it in Publish history. The other sites still publish.');
      return finish(false);
    }
    // A new site (Add a site): its venue menu is created first, in the same transaction.
    const id = venueMenuId || freeId(newMenuId(C.menu?.id, loc), longMenuId(C.menu?.id, loc), (x) => menuById.has(x));
    if (!id) { problem('id_taken', 'block', 'The id for this site\'s new menu is already taken. Nothing was changed.'); return finish(false); }
    const row = {
      id, name: C.menu?.name || 'Menu', description: C.menu?.description || '', is_default: applied.menus.length === 0,
      is_active: true, sort_order: applied.menus.length, scope: 'local', org_id: orgId,
    };
    W.menus.insert.push(row);
    const vrow = { ...row, location_id: loc };
    applied.menus.push(vrow);
    menuById.set(id, vrow);
    if (!site.venue_menu_id) W.maps.menu_site = { venue_menu_id: id };
    lines.push({ table: 'menus', id, column: '(new)', before: null, after: row.name });
    venueMenuId = id;
  }

  // ── 2. Menu name and description, only when "use at every site" is on ─────
  const menuRow = menuById.get(venueMenuId);
  if (C.menu?.use_name_everywhere && menuRow && (T.menu.has('name') || T.menu.has('description') || T.menu.has('use_name_everywhere'))) {
    if (!W.menus.insert.some((r) => r.id === venueMenuId)) {
      setCol('menus', menuRow, 'name', C.menu.name || menuRow.name);
      setCol('menus', menuRow, 'description', C.menu.description ?? '');
    }
  }

  // ── 2b. The Multi site menu's OTHER menus at this site (5.12.116, _shared/msmMenus.js) ──
  // Peter, 26 Nov 2026: "each site has multiple menus, they have online, instore ... catering
  // menus ... I like the different menus but need to be able to manage centrally in multi site".
  // A Multi site menu with no other menu (every one before this) has an empty list here, and every
  // line below that reads it does exactly what it did before.
  const extrasAll = allExtraMenus(C.menu);
  const extraVenue = new Map();             // extra menu id -> this site's menu id (null = not here)
  let putOnExtra = false;                   // this plan put a category on one of the other menus
  // The site's menu an extra menu is. make: publish makes it when the site has none yet.
  function extraVenueId(m, make) {
    if (extraVenue.has(m.id) && (extraVenue.get(m.id) || !make)) return extraVenue.get(m.id);
    const at = extraMenuAt(m, loc, menuById);
    if (at.off) { extraVenue.set(m.id, null); return null; }
    if (at.id) { extraVenue.set(m.id, at.id); return at.id; }
    if (!make || m.archived) return null;
    const id = freeId(extraVenueMenuId(m.id, loc), longExtraVenueMenuId(m.id, loc), (x) => menuById.has(x));
    if (!id) { problem('id_taken', 'block', `The id for this site's new "${m.name}" menu is already taken. Nothing was changed.`); extraVenue.set(m.id, null); return null; }
    // Never the default menu, and last in the site's list: a POS with no menu picked stays where it is.
    const row = { id, name: m.name, description: '', is_default: false, is_active: true, sort_order: applied.menus.length, scope: 'local', org_id: orgId };
    W.menus.insert.push(row);
    const vrow = { ...row, location_id: loc };
    applied.menus.push(vrow);
    menuById.set(id, vrow);
    lines.push({ table: 'menus', id, column: '(new)', before: null, after: row.name, extraMenuId: m.id });
    extraVenue.set(m.id, id);
    return id;
  }
  // 5.12.145: the site's copies of removed categories that hold nothing after this plan.
  const spareCategoryIds = () => {
    const out = [];
    for (const c of listOf(C.categories)) {
      if (!c || !c.archived) continue;
      const vid = venueCatOf(c.id);
      if (!vid) continue;
      if (applied.items.some((i) => i && (i.cat === vid || listOf(i.cats).includes(vid)))) continue;
      if (applied.categories.some((x) => x && x.parent_id === vid)) continue;
      if (listOf(C.categories).some((x) => x && !x.archived && venueCatOf(x.id) === vid)) continue;
      out.push(vid);
    }
    return out;
  };
  // 5.12.130: the menus publish made here for an other menu that is now removed, and that hold
  // nothing after this plan (no category has one as its home, no link points at one).
  const spareMenuIds = () => {
    const out = [];
    for (const m of extrasAll) {
      if (!m.archived) continue;
      for (const id of [extraVenueMenuId(m.id, loc), longExtraVenueMenuId(m.id, loc)]) {
        if (!menuById.has(id) || id === venueMenuId) continue;
        if (applied.categories.some((c) => c && c.menu_id === id)) continue;
        if (applied.links.some((l) => l && l.menu_id === id)) continue;
        out.push(id);
      }
    }
    return out;
  };
  // Every menu at this site the Multi site menu manages: the main one and the other menus that are here.
  const managedMenuIds = () => {
    const out = new Set([venueMenuId]);
    for (const m of extrasAll) { const id = extraVenueId(m, false); if (id) out.add(id); }
    return out;
  };
  menusRead = true;
  // The site's menus a group category belongs on, main first: [{ id, name, main }]. A menu the site
  // does not have yet is made when make is true.
  function wantedMenus(c, make) {
    if (!c || c.archived) return [];
    const keys = menuKeysOf(c, catById, C.menu);
    const out = [];
    if (keys.includes(MAIN_MENU)) out.push({ id: venueMenuId, name: null, main: true });
    for (const m of extrasAll) {
      if (m.archived || !keys.includes(m.id)) continue;
      const id = extraVenueId(m, make);
      if (id) out.push({ id, name: m.name, main: false });
    }
    return out;
  }

  // ── Category helpers ──────────────────────────────────────────────────────
  const parentOf = () => new Map(applied.categories.map((c) => [c.id, c.parent_id || null]));
  // The site's own category a group category can take as its own here: the same name (as
  // normName reads it), the same parent, on the venue menu this Multi site menu writes into, and not
  // already mapped to a group category. Two that fit: the first by sort order, then id.
  function adoptableCategory(c, parentVid) {
    const want = normName(c.label);
    if (!want) return null;
    const taken = new Set([...catSite.values()].map((r) => r.venue_category_id).filter(Boolean));
    // 5.12.116: with other menus, the site's own category on ANY menu this group category belongs
    // on (a Catering only category takes the site's own one on its Catering menu).
    const mine = extrasAll.length ? new Set(wantedMenus(c, false).map((x) => x.id)) : new Set([venueMenuId]);
    const onMenu = (v) => mine.has(v.menu_id) || applied.links.some((l) => mine.has(l.menu_id) && l.category_id === v.id);
    const fits = applied.categories.filter((v) => v && !taken.has(v.id) && normName(v.label) === want
      && (v.parent_id || null) === (parentVid || null) && onMenu(v));
    fits.sort((a, b) => ((Number(a.sort_order) || 0) - (Number(b.sort_order) || 0)) || String(a.id).localeCompare(String(b.id)));
    return fits[0] || null;
  }
  const ensuring = new Set();
  function ensureCategory(cid, why) {
    if (!cid) return null;
    const c = catById.get(cid);
    if (!c) { problem('category_missing', 'block', 'A category this product needs is not in the Multi site menu.', { categoryId: cid }); return null; }
    const cs = catSite.get(cid);
    const existing = cs?.venue_category_id && vCatById.has(cs.venue_category_id) ? cs.venue_category_id : null;
    if (existing) return existing;
    if (c.archived) { problem('category_removed', 'block', `"${c.label}" has been taken off the Multi site menu, so nothing can go into it.`, { categoryId: cid }); return null; }
    if (ensuring.has(cid)) return null;           // a parent loop: never recurse forever
    ensuring.add(cid);
    const parentVid = c.parent_id ? ensureCategory(c.parent_id, why) : null;
    // 5.12.102 (Peter, Mozz, 25 Nov 2026: "I just brought in some items from sandy that have
    // categories but it hasnt pulled the category in"). A group category with no category at this
    // site yet TAKES the site's own category of the same name (same parent, on this menu, not
    // another group category's) instead of making a second one beside it. Nothing is written at
    // the site: only the map is saved, so the Multi site menu knows which category is its own here.
    if (!cs) {
      const own = adoptableCategory(c, parentVid);
      if (own) {
        W.maps.categories.push({ category_id: cid, venue_category_id: own.id });
        catSite.set(cid, { category_id: cid, location_id: loc, venue_category_id: own.id });
        adoptedCategories.push({ categoryId: cid, venueCategoryId: own.id, label: own.label });
        ensuring.delete(cid);
        return own.id;
      }
    }
    const id = cs?.venue_category_id || freeId(newCategoryId(cid, loc), longCategoryId(cid, loc), (x) => vCatById.has(x));
    if (!id) { problem('id_taken', 'block', `The id for new category "${c.label}" is already taken at this site.`, { categoryId: cid }); ensuring.delete(cid); return null; }
    // 5.12.116: its home menu. The main menu as always, unless the group says this category is
    // only on its other menus: then the first of those (made here if the site has none yet), or no
    // menu at all when this site has none of them.
    const homes = extrasAll.length ? wantedMenus(c, true) : [{ id: venueMenuId, name: null, main: true }];
    const home = homes[0] || null;
    const row = {
      id, menu_id: home ? home.id : null, parent_id: parentVid, label: c.label || 'Category', icon: c.icon ?? '🍽',
      color: c.color ?? '#3b82f6', accounting_group: c.accounting_group ?? '', sort_order: c.sort_order ?? 0,
      default_course: c.default_course ?? 1, image: c.image ?? null, scope: 'local', org_id: orgId,
    };
    W.categories.insert.push(row);
    const vrow = { ...row, location_id: loc };
    applied.categories.push(vrow);
    vCatById.set(id, vrow);
    for (const h of (c.parent_id ? homes.slice(0, 1) : homes)) {
      W.links.insert.push({ menu_id: h.id, category_id: id, sort_order: row.sort_order });
      applied.links.push({ menu_id: h.id, category_id: id, sort_order: row.sort_order });
      if (!h.main) putOnExtra = true;
    }
    if (!cs) W.maps.categories.push({ category_id: cid, venue_category_id: id });
    catSite.set(cid, { category_id: cid, location_id: loc, venue_category_id: id });
    newCategories.push({ categoryId: cid, venueCategoryId: id, label: row.label, why });
    lines.push({ table: 'categories', id, column: '(new)', before: null, after: row.label, categoryId: cid });
    ensuring.delete(cid);
    return id;
  }
  const venueCatOf = (cid) => {
    const cs = catSite.get(cid);
    return cs?.venue_category_id && vCatById.has(cs.venue_category_id) ? cs.venue_category_id : null;
  };
  // Is a venue item on the venue menu this Multi site menu writes into? (its category, or an extra one,
  // is on that menu by menu_id or a link; a child category follows its parent). No category at all
  // counts as on the menu, as Bring it in allows.
  const rowOnMenu = (row) => {
    const cats = [row?.cat, ...listOf(row?.cats)].filter(Boolean);
    if (!cats.length) return true;
    const menusHere = managedMenuIds();     // 5.12.116: the main menu and the group's other menus here
    const linked = new Set(applied.links.filter((l) => menusHere.has(l.menu_id)).map((l) => l.category_id));
    const on = (id, n = 0) => {
      const c = vCatById.get(id);
      if (!c || n > 20) return false;
      if (menusHere.has(c.menu_id) || linked.has(id)) return true;
      return c.parent_id ? on(c.parent_id, n + 1) : false;
    };
    return cats.some((id) => on(id));
  };

  // ── Product value helpers (central -> this venue) ─────────────────────────
  const siteActive = (p, ps) => !!ps && ps.active !== false && !p.archived;
  // An option only sub item: never on a menu by itself (type subitem, not sold on its own).
  const optionOnlyP = (p) => !!p && p.type === 'subitem' && p.sold_alone !== true;
  const HIDDEN = { pos: false, kiosk: false, online: false, onlineDelivery: false };
  const SHOWN = { pos: true, kiosk: true, online: true, onlineDelivery: true };
  // Where a product SOLD at a site shows when publish makes or promotes its row: the Multi site menu's
  // value, unless it shows nowhere (a sub item made sold on its own keeps the hidden value it was
  // made with), then everywhere, as the normal menu builder does for a new product.
  // 5.12.115: the order types it is not sold on (visibility.notSoldAs, src/lib/soldAs.js) always go
  // with it, also when the row gets the default switches.
  // 5.12.116: and where head office hides it (visibility.notShownOn): those switches off, the list kept.
  const soldVisibility = (p) => {
    const base = withNotSoldAs(p.visibility && typeof p.visibility === 'object' && Object.values(p.visibility).some((v) => v === true) ? p.visibility : SHOWN, notSoldAs(p));
    return notShownOn(p).length ? applyNotShownOn(base, notShownOn(p)) : base;
  };
  const basePrice = (p, ps) => (ps && ps.price != null ? Number(ps.price) : (p.default_price == null ? null : Number(p.default_price)));
  const channelPrice = (p, ps, k) => {
    const own = ps?.channel_prices && ps.channel_prices[k] != null ? ps.channel_prices[k] : null;
    if (own != null) return Number(own);
    const def = p.default_channels && p.default_channels[k] != null ? p.default_channels[k] : null;
    return def == null ? null : Number(def);
  };
  // 5.12.120 THE DELIVERY GUARD (msmModel PUBLISHED_CHANNELS). Delivery is written at a site only
  // where the Multi site menu holds a delivery price for this product there, or where this very change
  // moved the group's or the site's delivery price (so taking one away does take it away). A
  // delivery price the site set for itself, that the Multi site menu never held, is left alone: an
  // edit to Takeaway must never clear it. Every other order type is written as before.
  const writesChannel = (p, ps, k, w) => k !== 'delivery' || channelPrice(p, ps, k) != null
    || (w && w.defaultChannelKeys instanceof Set && w.defaultChannelKeys.has('delivery'))
    || (w && w.channelKeys instanceof Set && w.channelKeys.has('delivery'));
  // 5.12.104 TAX PROFILES BY NAME (Peter, Mozz, 25 Nov 2026: the Multi site menu's Tax view read "No
  // tax rate" in every box, and the product sheet offered only old style rates, while every site
  // charged through its "Prepared food" profile, 8.45% at three sites and 9.45% at two).
  // A product's tax given as a NAME with no percent is a tax PROFILE at a site that has ONE real
  // profile of that name (not a generated copy of a rate): publish puts that site's own profile on
  // the item, so one name carries each site's own rates. A name with a percent is a rate, as before.
  const lowerName = (x) => String(x ?? '').trim().toLowerCase();
  const realProfilesHere = Array.isArray(V.taxProfiles)
    ? V.taxProfiles.filter((x) => x && x.active !== false && !(x.generated_from_rate_id ?? x.generatedFromRateId)) : null;
  const taxProfileFor = (p) => {
    const name = lowerName(p?.tax_rate_name);
    if (!name || !(p.tax_rate_percent == null || p.tax_rate_percent === '') || !realProfilesHere) return null;
    const hit = realProfilesHere.filter((x) => lowerName(x.name) === name);
    return hit.length === 1 ? hit[0] : null;
  };
  const mapTax = (p, { quiet = false } = {}) => {
    const profile = taxProfileFor(p);
    if (profile) return { id: null, ok: true, profileId: profile.id };
    const r = mapTaxRate(p, applied.taxRates);
    if (!r.ok && !quiet) {
      const pct = p.tax_rate_percent == null ? '' : `${pctText(p.tax_rate_percent)} `;
      const byName = (p.tax_rate_percent == null || p.tax_rate_percent === '') && p.tax_rate_name;
      problem('no_tax_rate', 'block', byName
        ? `This site has no tax profile or rate called "${p.tax_rate_name}" for "${pname(p)}". Add it in that site's Settings, Tax.`
        : `This site has no ${pct}VAT rate${p.tax_rate_name ? ` called "${p.tax_rate_name}"` : ''} for "${pname(p)}". Add it in Settings, Tax.`, { productId: p.id });
    }
    return r;
  };

  // ── Sub items for options (round 2) ───────────────────────────────────────
  // The venue item an option points at for central product `pid` at this site. A sub item with no
  // row here is added in this same write as an option only sub item. null = cannot (blocking).
  function ensureSubItem(pid, why) {
    const p = productById.get(pid);
    const ps = psBy.get(pid);
    if (ps && vItemById.has(ps.venue_item_id)) return ps.venue_item_id;
    // On sale here and about to be inserted by this same plan (step 3 below): items are written
    // before groups, so the option can point at it.
    if (p && ps && willInsert(p, ps)) return ps.venue_item_id;
    if (!p) { problem('sub_item_missing', 'block', `The option "${why}" uses a sub item that is not in the Multi site menu.`); return null; }
    if (p.archived) { problem('sub_item_removed', 'block', `The option "${why}" uses "${pname(p)}", which was removed from the Multi site menu. Turn the option off or pick another sub item.`, { productId: pid }); return null; }
    const id = ps?.venue_item_id || newItemId(p, loc);
    if (vItemById.has(id)) { problem('id_taken', 'block', `The id for sub item "${pname(p)}" is already taken at this site.`, { productId: pid }); return null; }
    const tax = mapTax(p, { quiet: true });
    const pricing = { base: p.default_price == null ? 0 : Number(p.default_price) };
    const row = {
      id, name: p.name, menu_name: p.menu_name ?? p.name, receipt_name: p.receipt_name ?? p.name, kitchen_name: p.kitchen_name ?? p.name,
      description: p.description ?? '', type: 'subitem', cat: null, cats: [], parent_id: null, sort_order: p.sort_order ?? 0,
      pricing, allergens: listOf(p.allergens), assigned_modifier_groups: [],
      visibility: { pos: false, kiosk: false, online: false, onlineDelivery: false }, sold_alone: false, archived: false,
      tax_rate_id: tax.ok ? tax.id : null, image: p.image ?? null, scope: 'local', org_id: orgId, tags: listOf(p.tags), item_code: null,
      ...(tax.profileId ? { tax_profile_id: tax.profileId } : {}),
    };
    W.items.insert.push(row);
    const vr = { ...row, location_id: loc };
    applied.items.push(vr);
    vItemById.set(id, vr);
    insertedItems.add(id);
    writtenItems.add(id);
    if (!ps) {
      // Recorded as what the venue row really is: an option only product is "on" here (that is all
      // it ever is); a product sold on its own is NOT on sale here, only used by an option, so the
      // grid, Change prices and the sales checks never count it (round 2 review). Turning it on
      // later promotes this row (step 3).
      const active = optionOnlyP(p);
      W.maps.items.push({ product_id: pid, venue_item_id: id, active });
      psBy.set(pid, { product_id: pid, location_id: loc, venue_item_id: id, active, price: null, channel_prices: null, kept: {} });
    }
    lines.push({ table: 'items', id, column: '(new)', before: null, after: p.name, productId: pid, subItemFor: why });
    return id;
  }

  // ── Modifier group helpers ────────────────────────────────────────────────
  const ensuringGroups = new Set();
  const optionKept = (os) => (os && os.kept && typeof os.kept === 'object' ? os.kept : {});
  const optionActive = (o, os, g) => !!os && os.active === true && !o.archived && !g.archived;
  // The venue option ids OTHER options of the same group already hold at this site (recorded
  // centrally, on or off): never adopted or minted for another option (two central ids can share
  // their first 12 characters; found by the SQL harness, 17 Oct 2026).
  const heldByOthers = (o) => new Set(listOf(C.options).filter((x) => x.group_id === o.group_id && x.id !== o.id)
    .map((x) => osBy.get(x.id)?.venue_option_id).filter(Boolean));
  // A free option id inside one venue group's list.
  const freeOptionId = (o, entries) => { const held = heldByOthers(o); return freeId(newOptionId(o.id), longOptionId(o.id), (x) => held.has(x) || entries.some((e) => e && e.id === x)); };
  // One venue option entry for central option o at this site.
  function buildEntry(o, os, id, legacy) {
    const kept = optionKept(os);
    const e = { id, name: has(kept, 'name') ? kept.name : (o.name ?? 'Option'), price: os && os.price != null ? Number(os.price) : Number(o.price ?? 0) };
    if (has(kept, 'item_link')) { if (kept.item_link) e.itemId = kept.item_link; }
    else if (o.product_id) {
      const iid = ensureSubItem(o.product_id, e.name);
      if (!iid) return null;
      e.itemId = iid;
    }
    if (has(kept, 'sub_group')) { if (kept.sub_group) e.subGroupId = kept.sub_group; }
    else if (o.sub_group_id && !legacy) {
      const sg = ensureGroup(o.sub_group_id, e.name);
      if (!sg) return null;
      e.subGroupId = sg;
    }
    return e;
  }
  function ensureGroup(gid, why = null) {
    const gs = groupSite.get(gid);
    if (gs?.venue_group_id && vGroupById.has(gs.venue_group_id)) return gs.venue_group_id;
    const g = groupById.get(gid);
    if (!g) { problem(why ? 'then_ask_missing' : 'group_missing', why ? 'block' : 'warn', why ? `The option "${why}" asks a group that is not in the Multi site menu.` : 'A modifier group on this product is not in the Multi site menu, so it was left off.', { groupId: gid }); return null; }
    if (g.archived) {
      if (why) problem('then_ask_removed', 'block', `The option "${why}" asks "${g.name}", which was removed from the Multi site menu.`, { groupId: gid });
      return null;                            // removed: never put on a product again
    }
    if (ensuringGroups.has(gid)) { problem('then_ask_loop', 'block', `"${g.name}" asks itself again through "Then ask", so customers could never finish. Change one of the "Then ask" groups.`, { groupId: gid }); return null; }
    ensuringGroups.add(gid);
    const id = gs?.venue_group_id || freeId(newGroupId(gid, loc), longGroupId(gid, loc), (x) => vGroupById.has(x));
    if (!id) { problem('id_taken', 'block', `The id for modifier group "${g.name}" is already taken at this site.`, { groupId: gid }); ensuringGroups.delete(gid); return null; }
    const { rows, legacy } = optionsOf(g);
    const options = [];
    let failed = false;
    for (const o of rows) {
      const os = legacy ? { active: true, price: null, venue_option_id: o._legacyVenueId, kept: {} } : osBy.get(o.id);
      if (!optionActive(o, os, g)) continue;
      const oid = os.venue_option_id || freeOptionId(o, options);
      if (!oid) { problem('id_taken', 'block', `The id for option "${o.name}" in "${g.name}" is already taken.`, { groupId: gid }); failed = true; continue; }
      const e = buildEntry(o, os, oid, legacy);
      if (!e) { failed = true; continue; }
      options.push(e);
      if (!legacy && os.venue_option_id !== oid) { W.maps.options.push({ option_id: o.id, venue_option_id: oid }); osBy.set(o.id, { ...os, venue_option_id: oid }); }
    }
    ensuringGroups.delete(gid);
    if (failed && why) return null;
    const row = {
      id, name: g.name || 'Options', min: g.min ?? 0, max: g.max ?? 1, min_select: g.min ?? 0, max_select: g.max ?? 1,
      selection_type: g.selection_type || 'single', options, sort_order: g.sort_order ?? 0,
    };
    W.groups.insert.push(row);
    const vrow = { ...row, location_id: loc };
    applied.groups.push(vrow);
    vGroupById.set(id, vrow);
    writtenGroups.add(id);
    if (!gs) W.maps.groups.push({ group_id: gid, venue_group_id: id });
    groupSite.set(gid, { group_id: gid, location_id: loc, venue_group_id: id, kept: {} });
    lines.push({ table: 'groups', id, column: '(new)', before: null, after: row.name, groupId: gid });
    return id;
  }

  const mapCats = (p) => listOf(p.extra_category_ids).map((cid) => venueCatOf(cid) || ensureCategory(cid, p.name)).filter(Boolean);
  const mapParent = (p) => {
    if (!p.parent_product_id) return null;
    const pps = psBy.get(p.parent_product_id);
    if (!pps) { problem('size_parent_missing', 'block', `"${pname(p)}" is a variant of a product that is not at this site.`, { productId: p.id }); return null; }
    return pps.venue_item_id;
  };
  const mapGroups = (p) => listOf(p.modifier_groups).map((g) => {
    if (!g) return null;
    const { groupId, ...rest } = typeof g === 'string' ? { groupId: g } : g;
    const vid = groupId ? ensureGroup(groupId) : null;
    return vid ? { ...rest, groupId: vid } : null;
  }).filter(Boolean);
  // ── Combos (5.12.124, stage 2 of Combo products) ──────────────────────────
  // The steps of a Combo AT THIS SITE. A step lists products of the Multi site menu; here each becomes
  // this site's own item of that product (its row is here already, or this same plan inserts it).
  //   * A product not sold here is LEFT OUT of the step here (said once, when the steps are written).
  //   * A step nobody has to answer that ends up with no product is left out here too.
  //   * A step that MUST be answered always stays, even with too few products: the health check
  //     (msmHealth combo_step_unmet) then holds this site back in words, and the other sites still
  //     publish. It is never quietly made optional.
  // A Combo never lists itself. Nothing here is read before the product loop below (stepItemAt asks
  // willInsert, which reads `work`): finish() can run early and must never reach for it (5.12.122).
  const comboLeft = new Map();              // product id -> [{ stepName, name }] left out here
  const stepItemAt = (pid) => {
    const sp = productById.get(pid);
    const sps = psBy.get(pid);
    if (!sp || sp.archived || !sps || !siteActive(sp, sps)) return null;
    if (vItemById.has(sps.venue_item_id)) return sps.venue_item_id;
    return willInsert(sp, sps) ? sps.venue_item_id : null;
  };
  const mapCombo = (p) => {
    if ((p.type || 'simple') !== COMBO_TYPE) return null;
    const steps = comboStepsOf(p.combo);
    if (!steps.length) return null;
    const { steps: here, left } = mapStepProducts(steps, (id) => (id === p.id ? null : stepItemAt(id)));
    comboLeft.set(p.id, left.map((l) => {
      const sp = productById.get(l.itemId);
      return { stepName: l.stepName, name: sp ? (sp.menu_name || sp.name || 'A product') : null, removed: !!sp && !!sp.archived };
    }));
    // Every step could be skipped and none has a product here: the Combo keeps its steps (each one
    // empty), never becoming a plain product sold at the set price with nothing picked. The health
    // check holds the site back in words (msmHealth combo_nothing_here). Review of 27 Nov 2026.
    if (!here.length) return comboColumnValue(steps.map((s) => ({ ...s, products: [] })));
    return comboColumnValue(here);
  };
  // Said once the steps are really written here (a warning: the publish goes through).
  const sayComboLeft = (p, meta) => {
    const combo = p.menu_name || p.name;
    for (const l of comboLeft.get(p.id) || []) {
      problem('combo_pick_left_out', 'warn', !l.name
        ? `"${l.stepName}" in "${combo}" lists a product that is no longer in the Multi site menu. It is left out.`
        : l.removed
          ? `"${l.name}" was removed from the Multi site menu, so it is left out of "${l.stepName}" in "${combo}".`
          : `"${l.name}" is not sold at this site, so it is left out of "${l.stepName}" in "${combo}" here.`, meta);
    }
  };

  // The venue value of one column for product p at this site. undefined = cannot be worked out.
  // 5.12.30 (Peter, 2 Nov 2026: groups published onto the pizzas "are not on the POS"): the kind of
  // row a venue gets. A top level product with option groups is never written as plain 'simple',
  // because the till skips the options screen for 'simple' (POSSurface needsModal). The same rule
  // the Back Office writer has always applied (menuItemWrite.itemTypeOf). Any other kind is kept.
  const venueType = (p) => {
    const t = p.type || 'simple';
    if (t === 'simple' && !p.parent_product_id && mapGroups(p).length > 0) return 'modifiable';
    return t;
  };
  const columnValue = (p, ps, column) => {
    switch (column) {
      case 'name': return p.name;
      case 'menu_name': return p.menu_name ?? p.name;
      // 5.12.189: a "New item" left over from when the product was made never reaches a receipt or
      // kitchen ticket once the product has its real name (Coffee Boy, 45 products, 2 Dec 2026).
      case 'receipt_name': return realName(p.receipt_name, p);
      case 'kitchen_name': return realName(p.kitchen_name, p);
      case 'description': return p.description ?? '';
      case 'type': return venueType(p);
      // 5.12.187: a variant with no category of its own follows its parent's (Peter, Coffee Boy, 1 Dec
      // 2026: "it should be following the parent").
      case 'cat': { const cid = p.category_id || parentCategoryOf(p); return cid ? (venueCatOf(cid) || ensureCategory(cid, p.name)) : null; }
      case 'cats': return mapCats(p);
      case 'parent_id': return mapParent(p);
      case 'allergens': return listOf(p.allergens);
      case 'tags': return listOf(p.tags);
      case 'image': return p.image ?? null;
      case 'visibility': return p.visibility || { pos: true, kiosk: true, online: true };
      case 'sold_alone': return !!p.sold_alone;
      case 'item_code': return p.item_code ?? null;
      case 'assigned_modifier_groups': return mapGroups(p);
      // null = no steps here. A product that is not a Combo leaves the site's value alone: a former
      // Combo keeps its steps parked at the site, as Menu Manager does (review of 27 Nov 2026: the
      // first import otherwise planned to clear them and the database refused the kept key).
      case 'combo': return (p.type || 'simple') === COMBO_TYPE ? mapCombo(p) : undefined;
      case 'archived': return !siteActive(p, ps);
      case 'tax_rate_id': { const r = mapTax(p); return r.ok ? r.id : undefined; }
      default: return undefined;
    }
  };

  // The four keys of a size's product row at this site, as that row ends this write (parents are
  // planned before their sizes). null when the product's row is not here.
  const parentTypeKeys = (p) => {
    const pps = psBy.get(p.parent_product_id);
    const parentRow = pps ? vItemById.get(pps.venue_item_id) : null;
    if (!parentRow) return null;
    const pto = parentRow.tax_overrides && typeof parentRow.tax_overrides === 'object' ? parentRow.tax_overrides : {};
    const out = {};
    for (const k of ORDER_TYPE_TAX_KEYS) if (has(pto, k)) out[k] = pto[k];
    return out;
  };
  // 18 Oct follow up: a size with NO VAT rate of its own is charged its product's rate on the POS
  // and the kiosk only while it has no VAT keys of its own (store addItem, kioskLineTaxRefs). Giving
  // it its product's order type keys would move its eat in VAT to the site's standard rate, so it is
  // blocked in words instead (no live size has no rate today; the product sheet refuses a new one).
  const sizeNoRate = (p, meta) => problem('size_no_rate', 'block', `The variant "${pname(p)}" has no VAT rate of its own at this site, so giving it its product's VAT by order type would charge its eat in VAT at the site's standard rate. Give the variant its VAT in the multi site menu, then publish again. Nothing was changed.`, meta);
  const parentRowOf = (p) => { const pps = psBy.get(p.parent_product_id); return pps ? vItemById.get(pps.venue_item_id) || null : null; };

  // VAT by order type for a NEW venue row: the four keys mapped; a new size takes its product's
  // (17 Oct recheck, as Menu Manager cascades them to every size).
  const newRowTaxOverrides = (p, tax = null) => {
    if (p.parent_product_id) {
      const keys = parentTypeKeys(p) || {};
      if (tax?.ok && tax.id == null && Object.keys(keys).length && parentRowOf(p)?.tax_rate_id != null) { sizeNoRate(p, { productId: p.id }); return {}; }
      return keys;
    }
    const eff = effectiveTaxByType(p, productById);
    const out = {};
    for (const k of ORDER_TYPE_TAX_KEYS) {
      if (!eff[k]) continue;
      const m = mapRateDescriptor(eff[k], applied.taxRates);
      if (!m.ok) { problem('no_tax_rate_type', 'block', `This site has no ${pctText(eff[k].percent)} VAT rate called "${eff[k].name}" for "${pname(p)}" (${TAX_KEY_LABEL[k]}). Add it in that site's Settings, Tax, or set ${TAX_KEY_LABEL[k]} back to the product's VAT.`, { productId: p.id }); continue; }
      out[k] = m.id;
    }
    return out;
  };

  // VAT by order type on an existing venue row (design 5.3, review blockers 2 and 3).
  function planTypeVat(p, ps, vrow, keys, meta, w) {
    const kept = ps.kept && typeof ps.kept === 'object' ? ps.kept : {};
    const keptTax = kept.tax_overrides && typeof kept.tax_overrides === 'object' && !w.keptCleared.has('tax_overrides') ? kept.tax_overrides : {};
    const keptKey = (k) => has(keptTax, k) && !w.keptCleared.has(`tax_overrides:${k}`);
    const isSize = !!p.parent_product_id;
    let wrote = false;
    let parentRow = null;
    if (isSize) {
      // 17 Oct recheck: a size takes its product's four keys at this site, as its product's row ends
      // this write (Menu Manager cascades taxOverrides to every size; online, QR and delivery orders
      // read the size row's own keys). Every other key the size has stays; a key it keeps stays.
      const pps = psBy.get(p.parent_product_id);
      parentRow = pps ? vItemById.get(pps.venue_item_id) : null;
      const want = parentTypeKeys(p);
      if (!want) return;                        // its product is not here (said elsewhere)
      const ownKeys = vrow.tax_overrides && typeof vrow.tax_overrides === 'object' ? Object.keys(vrow.tax_overrides) : [];
      const adds = ORDER_TYPE_TAX_KEYS.some((k) => !keptKey(k) && has(want, k));
      if (vrow.tax_rate_id == null && !vrow.tax_profile_id && parentRow?.tax_rate_id != null && !ownKeys.length && adds) { sizeNoRate(p, meta); return; }
      for (const k of ORDER_TYPE_TAX_KEYS) {
        if (keptKey(k)) continue;
        wrote = setTaxKey(vrow, k, has(want, k) ? want[k] : undefined, meta) || wrote;
      }
    } else {
      const eff = effectiveTaxByType(p, productById);
      for (const k of keys) {
        if (keptKey(k)) continue;
        if (!eff[k]) { wrote = setTaxKey(vrow, k, undefined, meta) || wrote; continue; }
        const m = mapRateDescriptor(eff[k], applied.taxRates);
        if (!m.ok) { problem('no_tax_rate_type', 'block', `This site has no ${pctText(eff[k].percent)} VAT rate called "${eff[k].name}" for "${pname(p)}" (${TAX_KEY_LABEL[k]}). Add it in that site's Settings, Tax, or set ${TAX_KEY_LABEL[k]} back to the product's VAT.`, meta); continue; }
        wrote = setTaxKey(vrow, k, m.id, meta) || wrote;
      }
      // Drive thru and collection read takeaway only when the site has no key of their own.
      if (eff.takeaway && keys.includes('takeaway')) {
        const own = ['drive-thru', 'collection'].filter((k) => has(vrow.tax_overrides || {}, k));
        if (own.length) problem('own_alias_vat', 'warn', `This site has its own ${own.map((k) => (k === 'drive-thru' ? 'Drive thru' : 'Collection')).join(' and ')} VAT on "${pname(p)}", so the group Takeaway VAT will not reach ${own.length === 1 ? 'it' : 'them'} there.`, meta);
      }
    }
    if (!wrote) return;
    const anyType = ORDER_TYPE_TAX_KEYS.some((k) => has(vrow.tax_overrides || {}, k));
    // A size's rate is its own, else its product's (the till's chain for a size line).
    const rateAfter = vrow.tax_rate_id ?? (isSize ? parentRow?.tax_rate_id ?? null : null);
    if (vrow.tax_profile_id) {
      if (!anyType) return;
      const mirror = venueProfileIsMirror(V, vrow.tax_profile_id, rateAfter);
      if (mirror === null) { problem('tax_profiles_unread', 'block', `Could not read this site's tax profiles, so VAT by order type for "${pname(p)}" was not checked. Try again.`, meta); return; }
      if (!mirror) {
        problem('real_tax_profile', 'block', isSize
          ? `This site uses a tax profile on the variant "${pname(p)}", so its VAT by order type would not change. Set its tax in Settings, Tax.`
          : `This site uses a tax profile on "${pname(p)}". Set its tax in Settings, Tax.`, meta);
        return;
      }
      setCol('items', vrow, 'tax_profile_id', null, { ...meta, profileCleared: true });
    } else if (!anyType && ps.cleared_tax_profile_id) {
      // The order type VAT is gone again (Undo): the old copy of its own rate goes back.
      if (venueProfileIsMirror(V, ps.cleared_tax_profile_id, rateAfter) === true) setCol('items', vrow, 'tax_profile_id', ps.cleared_tax_profile_id, { ...meta, profileRestored: true });
    }
  }

  // Will step 3 insert this product here? (the same test as the loop below)
  function willInsert(p, ps) {
    const w = work.get(p.id);
    if (!w || !siteActive(p, ps) || vItemById.has(ps.venue_item_id)) return false;
    return w.prodOp === 'create' || w.siteOp === 'create' || T.sitesCreated.has(loc) || w.siteFields.has('active') || w.prodFields.has('archived');
  }

  // ── 3. Which products this site must look at ──────────────────────────────
  const work = new Map();   // productId -> { prodOp, prodFields:Set, siteOp, siteFields:Set, keptCleared:Set, keptAdded:Set }
  const add = (pid) => { if (!work.has(pid)) work.set(pid, { prodOp: null, prodFields: new Set(), siteOp: null, siteFields: new Set(), keptCleared: new Set(), keptAdded: new Set() }); return work.get(pid); };
  for (const [pid, t] of T.products) {
    const w = add(pid); w.prodOp = t.op; t.fields.forEach((f) => w.prodFields.add(f));
    if (t.defaultChannelKeys instanceof Set) w.defaultChannelKeys = new Set(t.defaultChannelKeys);
  }
  for (const [key, t] of T.productSites) {
    const [pid, l] = key.split('|');
    if (l !== loc) continue;
    const w = add(pid); w.siteOp = t.op; t.fields.forEach((f) => w.siteFields.add(f)); t.keptCleared.forEach((k) => w.keptCleared.add(k));
    (t.keptAdded || []).forEach((k) => w.keptAdded.add(k));
    if (t.fields.has('channel_prices')) w.channelKeys = t.channelKeys === undefined || t.channelKeys === null ? null : new Set(t.channelKeys);
  }
  // A product's VAT by order type reaches every size of it (17 Oct recheck: a size takes its
  // product's four keys, as Menu Manager cascades them): the product's VAT by order type changed,
  // or this site gave back a key it kept on the product ("Use the group's").
  const parentTypeVatAt = (pid) => {
    if (T.products.get(pid)?.fields.has('tax_by_type')) return true;
    const ts = T.productSites.get(`${pid}|${loc}`);
    return !!ts && [...ts.keptCleared].some((k) => k === 'tax_overrides' || k.startsWith('tax_overrides:'));
  };
  for (const p of listOf(C.products)) {
    if (!p.parent_product_id) continue;
    if (parentTypeVatAt(p.parent_product_id)) add(p.id).prodFields.add('tax_by_type');
  }
  if (T.sitesCreated.has(loc)) for (const pid of psBy.keys()) { const w = add(pid); if (!w.siteOp) w.siteOp = 'create'; }
  // 5.12.124: a Combo's steps name other products. When one of those is touched here (made, turned
  // on or off at this site, removed), the Combo's steps at this site are worked out again, so the
  // product joins or leaves the step here. Nothing is written when the answer is the same.
  // Review of 27 Nov 2026: also when the Combo is in this publish for another reason (its price, its
  // name), or the product would join its step only after a later publish; never a removed Combo,
  // and never one whose row the site deleted by hand (unless this publish touches it anyway).
  for (const p of listOf(C.products)) {
    if (!p || p.archived || (p.type || 'simple') !== COMBO_TYPE || !psBy.has(p.id)) continue;
    if (!comboProductIds(p.combo).some((id) => work.has(id))) continue;
    if (!work.has(p.id) && !vItemById.has(psBy.get(p.id).venue_item_id)) continue;
    add(p.id).prodFields.add('combo');
  }

  // Parents before sizes, so a new parent's id is planned before its sizes point at it.
  const order = [...work.keys()].filter((pid) => productById.has(pid) && psBy.has(pid));
  const depth = (pid, n = 0) => { const p = productById.get(pid); return p?.parent_product_id && n < 10 ? 1 + depth(p.parent_product_id, n + 1) : 0; };
  order.sort((a, b) => depth(a) - depth(b));

  for (const pid of order) {
    const p = productById.get(pid);
    const ps = psBy.get(pid);
    const w = work.get(pid);
    const meta = { productId: pid };
    const vrow = vItemById.get(ps.venue_item_id);
    const kept = ps.kept && typeof ps.kept === 'object' ? ps.kept : {};
    const keptBlocks = (col) => has(kept, col) && !w.keptCleared.has(col);

    if (!vrow) {
      // Not at the venue: insert only when it should be on sale there.
      if (!siteActive(p, ps)) continue;
      const creating = w.prodOp === 'create' || w.siteOp === 'create' || T.sitesCreated.has(loc);
      if (!creating && !(w.siteFields.has('active') || w.prodFields.has('archived'))) {
        problem('venue_product_missing', 'warn', `"${pname(p)}" is no longer at the venue (removed by hand). Turn it on at this site again to put it back.`, meta);
        continue;
      }
      const tax = mapTax(p);
      const pricing = { base: basePrice(p, ps) };
      // 5.12.120: a delivery price goes on a new row only when the Multi site menu holds one.
      for (const k of PUBLISHED_CHANNELS) { if (k === 'delivery' && channelPrice(p, ps, k) == null) continue; pricing[k] = channelPrice(p, ps, k); }
      // 5.12.124: a new Combo is born with its steps. The key is only there for a Combo that has
      // steps here, so a publish that adds any other product sends exactly what it always did.
      const comboHere = mapCombo(p);
      const row = {
        id: ps.venue_item_id, name: p.name, menu_name: p.menu_name ?? p.name, receipt_name: p.receipt_name ?? p.name,
        kitchen_name: p.kitchen_name ?? p.name, description: p.description ?? '', type: venueType(p),
        cat: columnValue(p, ps, 'cat'), cats: mapCats(p), parent_id: mapParent(p), sort_order: p.sort_order ?? 0,
        pricing, allergens: listOf(p.allergens), assigned_modifier_groups: mapGroups(p),
        visibility: optionOnlyP(p) ? withNotShownOn(HIDDEN, notShownOn(p)) : soldVisibility(p), sold_alone: !!p.sold_alone, archived: false,
        tax_rate_id: tax.ok ? tax.id : null, image: p.image ?? null, scope: 'local', org_id: orgId,
        tags: listOf(p.tags), item_code: p.item_code ?? null, tax_overrides: newRowTaxOverrides(p, tax),
        ...(tax.profileId ? { tax_profile_id: tax.profileId } : {}),
        ...(comboHere ? { combo: comboHere } : {}),
      };
      W.items.insert.push(row);
      const vr = { ...row, location_id: loc };
      applied.items.push(vr);
      vItemById.set(row.id, vr);
      insertedItems.add(row.id);
      writtenItems.add(row.id);
      if (comboHere) sayComboLeft(p, meta);
      const parentP = p.parent_product_id ? productById.get(p.parent_product_id) : null;
      lines.push({
        table: 'items', id: row.id, column: '(new)', before: null, after: p.name, ...meta,
        // The price it goes on sale at here, and the product a size belongs to (the preview names
        // both: "House Red, 250 ml glass: new here at 8.25").
        price: p.type === 'variants' ? null : pricing.base, parentName: parentP ? (parentP.menu_name || parentP.name || null) : null,
      });
      continue;
    }

    // A CREATE that meets a venue row already there (17 Oct verification). The ids publish makes
    // are the sharing engine's, so a site's OWN copy of a product can already hold the id: the
    // Multi site menu must never take it over by writing only prices and on or off into it.
    //   * Add a site: a product the new site already sells (its own copy, on or off). A site that
    //     JOINS with what it sells (Builder B recheck: Add a site's "Join with what it sells now",
    //     msmBringIn.planJoinSite) links each of those with Bring in, whose create always carries
    //     the site's kept values and is proven to write nothing: that one passes, as below.
    //   * Turn on at a site (or a new site row): a copy that sits in another of the site's menus,
    //     or in a category that is off this menu, so it would never show and its other menu's
    //     price would change. (Bring it in, from the Sites tab, links a copy in THIS menu.)
    if (!insertedItems.has(vrow.id)) {
      if (T.sitesCreated.has(loc) && !w.siteFields.has('kept')) {
        problem('site_has_product', 'block', `"${pname(p)}" is already at this site as its own product. Throw this draft away and add the site again: Add a site then offers "Join with what it sells now", which keeps everything it sells as it is. Nothing was changed.`, meta);
        continue;
      }
      const creating = w.siteOp === 'create' || w.prodOp === 'create';
      if (creating && !rowOnMenu(vrow)) {
        problem('own_copy_other_menu', 'block', `This site already has its own "${pname(p)}" in another of its menus (or in a category that is off this menu). Move it into this menu at the site, or bring it in from the Sites tab, then publish again. Nothing was changed.`, meta);
        continue;
      }
      // 17 Oct recheck: a turn on (or a new product) over the site's own row in THIS menu. Bring it
      // in links such a row on purpose: its product site create always carries the site's kept
      // values (even none) and is proven to write nothing. Any other create would take the site's
      // own product over (its price rewritten), and Undo would then turn it off.
      if (creating && !w.siteFields.has('kept')) {
        const own = vrow.menu_name || vrow.name || p.name;
        problem('own_copy_takeover', 'block', `This site already sells its own "${own}" (not in the Multi site menu). Turning the group's "${pname(p)}" on here would take that one over. To use it, bring it in from the Sites tab and link it to "${pname(p)}", then publish again. Nothing was changed.`, meta);
        continue;
      }
    }

    // An existing venue row: only the touched columns, and only where the value differs (an
    // adopted or imported product whose values came from this row plans nothing).
    const cols = new Set();
    const pricingKeys = new Set();
    const taxKeys = new Set();
    if (w.prodOp === 'remove') cols.add('archived');
    for (const f of w.prodFields) {
      if (f === 'default_price') { if (ps.price == null) pricingKeys.add('base'); continue; }
      if (f === 'default_channels') { PUBLISHED_CHANNELS.forEach((k) => { if (!(ps.channel_prices && ps.channel_prices[k] != null) && writesChannel(p, ps, k, w)) pricingKeys.add(k); }); continue; }
      if (f === 'tax_by_type') { ORDER_TYPE_TAX_KEYS.forEach((k) => taxKeys.add(k)); continue; }
      const col = PRODUCT_COLUMN[f];
      if (col && col !== 'pricing') cols.add(col);
      // 5.12.30: option groups added to a 'simple' product make it 'modifiable' in the same write.
      if (col === 'assigned_modifier_groups') cols.add('type');
    }
    for (const f of w.siteFields) {
      if (f === 'active') cols.add('archived');
      else if (f === 'price') pricingKeys.add('base');
      else if (f === 'channel_prices') {
        const moved = w.channelKeys;
        PUBLISHED_CHANNELS.forEach((k) => { if ((!moved || moved.has(k)) && writesChannel(p, ps, k, w)) pricingKeys.add(k); });
      }
    }
    // An option only row made into a product sold here (the sheet's "Also sold on its own", What is
    // this? set to A product, or turned on at a site where it was only an option): written whole,
    // like a new row, so the till shows it (POSSurface hides visibility.pos false) with its
    // category, price, VAT and groups. Otherwise only the touched columns are written.
    const wasOptionOnly = vrow.type === 'subitem' && vrow.sold_alone !== true;
    const nowSold = siteActive(p, ps) && !optionOnlyP(p);
    const promoteTouch = ['sold_alone', 'type', 'archived', 'category_id'].some((f) => w.prodFields.has(f))
      || w.siteFields.has('active') || w.siteOp === 'create' || w.prodOp === 'create';
    const promoting = wasOptionOnly && nowSold && promoteTouch;
    if (promoting) {
      ['type', 'sold_alone', 'cat', 'cats', 'visibility', 'tax_rate_id', 'assigned_modifier_groups', 'archived'].forEach((c) => cols.add(c));
      pricingKeys.add('base');
      PUBLISHED_CHANNELS.forEach((k) => { if (writesChannel(p, ps, k, w)) pricingKeys.add(k); });
      if (!p.parent_product_id) ORDER_TYPE_TAX_KEYS.forEach((k) => taxKeys.add(k));
    }
    for (const k of w.keptCleared) {
      if (k === 'tax_overrides') ORDER_TYPE_TAX_KEYS.forEach((x) => taxKeys.add(x));
      else if (k.startsWith('tax_overrides:')) taxKeys.add(k.slice(14));
      else if (k === NO_PRICE) pricingKeys.add('base');      // a price set here on purpose
      else cols.add(k);
    }
    if (w.keptAdded.has(NO_PRICE)) pricingKeys.add('base');   // "no price" put back (Undo)
    // 17 Oct recheck. No Standard price here (kept no_price, and no price of its own): nothing is
    // written into pricing.base, unless a change put "no price" back. A product priced by its sizes
    // never gets one written into its existing row at all.
    // Priced by its sizes HERE: what the row is at this site (a site that keeps its own kind of
    // product keeps it), or live sizes under it at this site.
    const sizedParent = pricingKeys.has('base') && ((keptBlocks('type') ? vrow.type === 'variants' : pricedBySizes(p, C.products))
      || applied.items.some((i) => i && i.parent_id === vrow.id && i.archived !== true));
    const noPriceHere = keepsNoPrice(ps) && ps.price == null;

    for (const col of cols) {
      // Where a product shows (till, kiosk, online, delivery) stays the site's own, as the normal
      // menu builder leaves it (Peter, 17 Oct 2026, UI issue 2). A new row still gets one.
      if (col === 'visibility' && !promoting) {
        // 5.12.115 "Sold as" (src/lib/soldAs.js; Peter, 26 Nov 2026: wine is dine in only). The
        // switches for WHERE it shows stay the site's, exactly as before. The order types it is
        // sold on are head office's: that one key is written, beside whatever the site has.
        if (!sameSoldAs(p, vrow)) {
          const want = notSoldAs(p);
          setCol('items', vrow, 'visibility', withNotSoldAs(vrow.visibility ?? null, want) ?? {}, { ...meta, soldAs: soldAsSummary({ visibility: { notSoldAs: want } }) || 'sold on every order type' });
        }
        // 5.12.116 "Shows on" (Peter, 26 Nov 2026: "I dont want certain categories to show at all
        // ... the less menus the better"). Where head office hides a product is the second thing
        // written here: each switch it names goes off, one it stopped naming comes back on, the
        // site's other switches stay as they are.
        // 5.12.119: a sub item that is only an option is never a product on a screen, so its
        // switches stay as they are (all off). Only the list is written: every screen leaves an
        // option out where its product's list names that screen (soldAs.js optionHiddenOn).
        const hide = notShownOn(p);
        const listOnly = optionOnlyP(p);
        if (!holdsNotShownOn(vrow, hide, { listOnly })) {
          setCol('items', vrow, 'visibility', applyNotShownOn(vrow.visibility ?? null, hide, { listOnly }), { ...meta, shownOn: shownOnSummary({ visibility: { notShownOn: hide } }) || 'shown everywhere', asOption: listOnly });
        }
        continue;
      }
      // 5.12.114 (Peter, 26 Nov 2026, Mozz: "36 changes were made at" each of four sites nobody had
      // touched). A sub item that is only an option is on no menu, so WHERE it sits at a site is
      // never the Multi site menu's to write or to compare. ensureSubItem (above) makes it at a site
      // with no category at all, while this loop wanted the Multi site menu's category on it: the two
      // disagreed the moment a publish finished, and every such sub item read as "category was
      // changed at the site". It keeps whatever the site has (its section at the site it came
      // from, none elsewhere). Made into a product sold on its own, it is written whole (promoting).
      if ((col === 'cat' || col === 'cats') && !promoting && wasOptionOnly && optionOnlyP(p)) continue;
      if (col !== 'archived' && keptBlocks(col)) continue;
      if (col === 'tax_rate_id') {
        // 5.12.104: the product names this site's own tax profile. The item takes it (the profile
        // comes before any rate on the item, which is left as the site has it).
        const profile = taxProfileFor(p);
        if (profile) {
          if (!sameValue(vrow.tax_profile_id ?? null, profile.id)) setCol('items', vrow, 'tax_profile_id', profile.id, { ...meta, profileSet: profile.name });
          continue;
        }
        // Back to "each site's own tax" (no name, no percent): a real profile on the item comes
        // off, so it follows its category and the site's default again. A generated copy of the
        // item's own rate is not a choice anybody made and stays, as before.
        const noTax = (p.tax_rate_name == null || p.tax_rate_name === '') && (p.tax_rate_percent == null || p.tax_rate_percent === '');
        if (noTax && vrow.tax_profile_id && venueProfileIsMirror(V, vrow.tax_profile_id, vrow.tax_rate_id ?? null) === false) {
          setCol('items', vrow, 'tax_profile_id', null, { ...meta, profileOff: true });
          continue;
        }
      }
      const v = col === 'visibility' ? soldVisibility(p) : columnValue(p, ps, col);
      if (v === undefined) continue;
      // A new VAT rate over a tax profile (17 Oct verification): the till reads the item's profile
      // first, so a generated copy of the OLD rate would keep charging it. The copy is cleared in
      // the same write; a real profile blocks, in words.
      if (col === 'tax_rate_id' && vrow.tax_profile_id && !sameValue(vrow.tax_rate_id ?? null, v ?? null)) {
        const mirror = venueProfileIsMirror(V, vrow.tax_profile_id, vrow.tax_rate_id ?? null);
        if (mirror === null) { problem('tax_profiles_unread', 'block', `Could not read this site's tax profiles, so the new VAT rate for "${pname(p)}" was not checked. Try again.`, meta); continue; }
        if (!mirror) { problem('real_tax_profile', 'block', `This site uses a tax profile on "${pname(p)}", so its VAT would not change. Set its tax in that site's Settings, Tax.`, meta); continue; }
        setCol('items', vrow, col, v, meta);
        setCol('items', vrow, 'tax_profile_id', null, { ...meta, profileCleared: true });
        continue;
      }
      // Steps are compared as the POS reads them: a site value it reads as the same steps (an empty
      // list saved by hand reads as none) is never written, and so never kept by the first import,
      // whose database function knows no kept `combo` (found while pinning the review, 27 Nov 2026).
      if (col === 'combo' && sameValue(comboColumnValue(comboStepsOf(vrow.combo)), v)) continue;
      const wrote = setCol('items', vrow, col, v, meta);
      if (wrote && col === 'combo') sayComboLeft(p, meta);
    }
    for (const k of pricingKeys) {
      if (k === 'base' && sizedParent) continue;
      if (k === 'base' && noPriceHere) {
        if (w.keptAdded.has(NO_PRICE)) { setPrice(vrow, 'base', null, { ...meta, noPrice: true }); continue; }
        // Said (once) for a product on sale here; an option only sub item's own price is never charged
        // (the row as it ends this write: a site may keep its own kind of product).
        if (siteActive(p, ps) && !(vrow.type === 'subitem' && vrow.sold_alone !== true)) {
          problem('no_price_kept', 'warn', `"${pname(p)}" has no price at this site, so the group price is not written here. To sell it at a price there, set its price for this site in the multi site menu.`, meta);
        }
        continue;
      }
      const v = k === 'base' ? basePrice(p, ps) : channelPrice(p, ps, k);
      if (k === 'base' && v == null) { problem('no_price', 'block', `"${pname(p)}" has no price at this site.`, meta); continue; }
      setPrice(vrow, k, v, meta);
    }
    if (taxKeys.size) planTypeVat(p, ps, vrow, [...taxKeys].filter((k) => ORDER_TYPE_TAX_KEYS.includes(k)), meta, w);
  }

  // ── 4a. Which menus a category is on, when the Multi site menu has more than one (5.12.116) ──
  // A group category is on a site's menu by its home menu (menu_id) or a link row, exactly as the
  // POS reads it (lib/menuMembership.js). Among the menus the Multi site menu manages here (its main
  // one and its other menus), the category goes on the ones the group says and comes off the rest.
  // A menu the site has on its own is never touched, nor is a link to it.
  function placeCategory(cid) {
    const c = catById.get(cid);
    const vid = venueCatOf(cid);
    if (!c || !vid) return;
    const vrow = vCatById.get(vid);
    const meta = { categoryId: cid };
    const want = wantedMenus(c, true);
    const wantIds = new Set(want.map((x) => x.id));
    const linkedTo = (mid) => applied.links.some((l) => l.menu_id === mid && l.category_id === vid);
    const mainName = menuById.get(venueMenuId)?.name || MAIN_MENU_WORDS;
    const nameOfMenu = (mid) => (mid === venueMenuId ? mainName : (extrasAll.find((m) => extraVenue.get(m.id) === mid)?.name || menuById.get(mid)?.name || 'menu'));
    // Off every managed menu it does not belong on.
    for (const mid of managedMenuIds()) {
      if (wantIds.has(mid)) continue;
      if (vrow.menu_id === mid) setCol('categories', vrow, 'menu_id', want[0] ? want[0].id : null, { ...meta, menuName: want[0] ? nameOfMenu(want[0].id) : nameOfMenu(mid), several: true });
      if (linkedTo(mid)) {
        W.links.delete.push({ menu_id: mid, category_id: vid });
        applied.links = applied.links.filter((l) => !(l.menu_id === mid && l.category_id === vid));
        lines.push({ table: 'links', id: vid, column: '(off menu)', before: mid, after: null, menuName: nameOfMenu(mid), ...meta });
      }
    }
    // On every menu it belongs on: its home when it has none (or just lost it), else a link.
    // A sub category needs no link of its own: it is on a menu because its top category is
    // (lib/menuMembership.js), so only its home is ever moved, above.
    for (const w of (c.parent_id ? [] : want)) {
      if (vrow.menu_id === w.id || linkedTo(w.id)) continue;
      if (!vrow.menu_id) {
        setCol('categories', vrow, 'menu_id', w.id, { ...meta, menuName: nameOfMenu(w.id), several: true });
      } else {
        const link = { menu_id: w.id, category_id: vid, sort_order: c.sort_order ?? 0 };
        W.links.insert.push(link);
        applied.links.push({ ...link });
        lines.push({ table: 'links', id: vid, column: '(on menu)', before: null, after: w.id, menuName: nameOfMenu(w.id), ...meta });
      }
      if (!w.main) putOnExtra = true;
    }
  }
  const placed = new Set();
  if (extrasAll.length) {
    const toPlace = new Set();
    const kidsOf = (id) => listOf(C.categories).filter((x) => x && x.parent_id === id).map((x) => x.id);
    const withKids = (id, n = 0) => { if (toPlace.has(id) || n > 25) return; toPlace.add(id); for (const k of kidsOf(id)) withKids(k, n + 1); };
    // The list of menus changed (one added, removed, matched to a site's menu, or a site left out):
    // every category is looked at. Else the ones whose menus, or on and off, the set touched.
    if (T.menu.has('extra_menus')) for (const c of listOf(C.categories)) toPlace.add(c.id);
    for (const [cid, t] of T.categories) if (t.op === 'remove' || t.fields.has('menu_keys') || t.fields.has('archived') || t.fields.has('parent_id')) withKids(cid);
    // 5.12.161 (Peter, 30 Nov 2026: "other eats is not sold in catering its unticked in multi site
    // but its still there in catering"). A category the Multi site menu took over from a site (Sandy's
    // own Other Eats) kept the menus the site had it on, and only a change to its own ticks ever moved
    // it. A publish (healMenus: the real publish and its preview) now puts every category of the
    // Multi site menu on exactly the menus it is ticked into, among the ones it manages at the site.
    // A menu the site has on its own (Sandy's Online, Delivery Apps) is still never touched.
    if (healMenus) for (const c of listOf(C.categories)) if (c && !c.archived) toPlace.add(c.id);
    for (const cid of toPlace) {
      if (adoptedCategories.some((a) => a.categoryId === cid)) continue;
      if (newCategories.some((n) => n.categoryId === cid)) continue;      // made by this plan, already placed
      placeCategory(cid);
      placed.add(cid);
    }
  }

  // ── 4a1. ONE NAME EVERYWHERE (5.12.166) ──
  // Peter, 30 Nov 2026: Sandy's copy of "Salads - À La Carte" was still called "Salads - Catering"
  // ("thats so confusing that this can happen"). A category the Multi site menu runs takes its name
  // at every site on each publish (healMenus: the real publish and its preview). A category the site
  // runs on its own is never touched.
  if (healMenus) {
    for (const c of listOf(C.categories)) {
      if (!c || c.archived) continue;
      const label = String(c.label ?? '').trim();
      if (!label) continue;
      const vid = venueCatOf(c.id);
      const vrow = vid ? vCatById.get(vid) : null;
      if (!vrow || String(vrow.label ?? '').trim() === label) continue;
      setCol('categories', vrow, 'label', label, { categoryId: c.id });
    }
  }

  // ── 4a2. A CATEGORY LEFT ON NO MENU AT ALL GOES BACK ON THE MAIN MENU (5.12.130) ──
  // Peter, 28 Nov 2026: "to avoid things like what happened yesterday when I deleted the main
  // menu". When a site's menu is deleted the database empties every category's home and drops its
  // links, so the categories are on NO menu: no POS, kiosk or online page shows them. A new main
  // menu was then set for Sandy, and nothing put the categories on it, because a category was
  // only ever placed when its own menus changed. So: on every publish to a site, a group category
  // that belongs on the main menu and is on no menu the site has (no home that still exists, no
  // link) gets the main menu as its home. A category that is still on another of the site's menus
  // is left alone (the site arranged that; the health check says so), and so is one this set
  // itself changes (section 4 does those). Checked on Ops, 28 Nov 2026: no site has one today.
  {
    const mainName = menuById.get(venueMenuId)?.name || MAIN_MENU_WORDS;
    for (const c of listOf(C.categories)) {
      if (!c || c.archived || c.parent_id || placed.has(c.id) || T.categories.has(c.id)) continue;
      if (adoptedCategories.some((x) => x.categoryId === c.id) || newCategories.some((x) => x.categoryId === c.id)) continue;
      const vid = venueCatOf(c.id);
      const vrow = vid ? vCatById.get(vid) : null;
      if (!vrow) continue;
      if (!menuKeysOf(c, catById, C.menu).includes(MAIN_MENU)) continue;
      if (vrow.menu_id && menuById.has(vrow.menu_id)) continue;                          // it has a home
      if (applied.links.some((l) => l.category_id === vid && menuById.has(l.menu_id))) continue;   // or a link
      setCol('categories', vrow, 'menu_id', venueMenuId, { categoryId: c.id, menuName: mainName, several: true });
    }
  }

  // ── 4. Categories the set touched ─────────────────────────────────────────
  // A category that holds a product (not removed), itself or in a category under it (5.12.159).
  const holdsProducts = (cid) => {
    const under = new Set([cid]);
    for (let grew = true, n = 0; grew && n < 10; n++) {
      grew = false;
      for (const k of listOf(C.categories)) if (k && k.parent_id && under.has(k.parent_id) && !under.has(k.id)) { under.add(k.id); grew = true; }
    }
    return listOf(C.products).some((p) => p && !p.archived && (under.has(p.category_id) || listOf(p.extra_category_ids).some((x) => under.has(x))));
  };
  for (const [cid, t] of T.categories) {
    const c = catById.get(cid);
    if (!c) continue;
    const vid = venueCatOf(cid);
    if (!vid) {
      // 5.12.159 (Peter, 30 Nov 2026: "catagories with nothing in them dont come in and they need
      // to"). A category made or changed in the Multi site menu reaches every site when it is
      // published, even with no products in it yet, so a menu can be built categories first.
      // Before, a category was only made at a site when a product there needed it. One the site
      // already has by the same name is taken (nothing is written there); a removed one never is.
      // Only a category with no products in it or under it: one that holds products still comes to
      // a site when a product there needs it, so a product on at one site only never leaves an
      // empty category at the others.
      if (t.op !== 'remove' && !c.archived && !holdsProducts(cid)) ensureCategory(cid, c.label);
      continue;
    }
    const vrow = vCatById.get(vid);
    const meta = { categoryId: cid };
    // 5.12.102: a category this plan just mapped to the site's own keeps the site's name, place and
    // colour (only a NEW category takes the group's): taking it writes nothing at the site.
    if (adoptedCategories.some((a) => a.categoryId === cid)) continue;
    // 5.12.116: with several menus, 4a has already put it on and off the right ones.
    if (placed.has(cid) && (t.op === 'remove' || (t.fields.has('archived') && c.archived))) continue;
    if (t.op === 'remove' || (t.fields.has('archived') && c.archived)) {
      if (vrow.menu_id === venueMenuId) setCol('categories', vrow, 'menu_id', null, meta);
      const had = applied.links.filter((l) => l.menu_id === venueMenuId && l.category_id === vid);
      if (had.length) {
        W.links.delete.push({ menu_id: venueMenuId, category_id: vid });
        applied.links = applied.links.filter((l) => !(l.menu_id === venueMenuId && l.category_id === vid));
        lines.push({ table: 'links', id: vid, column: '(off menu)', before: venueMenuId, after: null, ...meta });
      }
      continue;
    }
    // Brought back (archived false, directly or by Undo): back on the venue menu, with its link,
    // so its products show on the POS again (design 1.9: removal is reversible).
    // Already on the venue menu by its menu id (18 Oct follow up): nothing to bring back. A link
    // there would only be a second record of the same thing (menuMembership reads either).
    if (!placed.has(cid) && t.fields.has('archived') && !c.archived && vrow.menu_id !== venueMenuId) {
      setCol('categories', vrow, 'menu_id', venueMenuId, meta);
      if (!applied.links.some((l) => l.menu_id === venueMenuId && l.category_id === vid)) {
        const link = { menu_id: venueMenuId, category_id: vid, sort_order: c.sort_order ?? 0 };
        W.links.insert.push(link);
        applied.links.push({ ...link });
        lines.push({ table: 'links', id: vid, column: '(on menu)', before: null, after: venueMenuId, ...meta });
      }
    }
    for (const f of t.fields) {
      if (f === 'route_like_id' || f === 'archived' || f === 'menu_keys') continue;
      if (f === 'parent_id') {
        const pv = c.parent_id ? (venueCatOf(c.parent_id) || ensureCategory(c.parent_id, c.label)) : null;
        if (pv === vid) continue;
        setCol('categories', vrow, 'parent_id', pv, meta);
      } else if (['label', 'icon', 'color', 'accounting_group', 'default_course', 'sort_order', 'image'].includes(f)) {
        setCol('categories', vrow, f, c[f] ?? null, meta);
      }
    }
  }

  // ── 5. Option groups the set touched (round 2) ────────────────────────────
  const groupWork = new Set();
  for (const gid of T.groups.keys()) groupWork.add(gid);
  for (const key of T.groupSites.keys()) { const [gid, l] = key.split('|'); if (l === loc) groupWork.add(gid); }
  for (const oid of T.options.keys()) { const o = optionById.get(oid); if (o) groupWork.add(o.group_id); }
  for (const key of T.optionSites.keys()) { const [oid, l] = key.split('|'); if (l !== loc) continue; const o = optionById.get(oid); if (o) groupWork.add(o.group_id); }
  for (const gid of groupWork) planGroupAt(gid);

  function groupOp(vg) {
    const u = groupUpd.get(vg.id) || { id: vg.id, set: {}, options: [] };
    groupUpd.set(vg.id, u);
    writtenGroups.add(vg.id);
    return u;
  }
  function planGroupAt(gid) {
    const g = groupById.get(gid);
    const gs = groupSite.get(gid);
    const vg = gs?.venue_group_id ? vGroupById.get(gs.venue_group_id) : null;
    if (!g || !vg) return;                      // not at this site: made when a product needs it
    if (W.groups.insert.some((r) => r.id === vg.id)) return;   // made whole by this plan already
    const meta = { groupId: gid };
    const tg = T.groups.get(gid) || { op: null, fields: new Set() };
    const tgs = T.groupSites.get(`${gid}|${loc}`) || { op: null, fields: new Set(), keptCleared: new Set() };
    const kept = gs.kept && typeof gs.kept === 'object' ? gs.kept : {};
    const keptBlocks = (k) => has(kept, k) && !tgs.keptCleared.has(k);

    // Removed from the Multi site menu: never deleted here. Taken off the Multi site menu's products at this
    // site; a site's own products that use it keep it (they get the group as it stands).
    if (g.archived && (tg.op === 'remove' || tg.fields.has('archived'))) {
      const own = [];
      for (const i of applied.items) {
        if (!i || !listOf(i.assigned_modifier_groups).some((a) => gidOf(a) === vg.id)) continue;
        const managedPs = [...psBy.values()].find((x) => x.venue_item_id === i.id);
        if (!managedPs) { if (i.archived === false) own.push(i.menu_name || i.name || i.id); continue; }
        const mk = managedPs.kept && typeof managedPs.kept === 'object' ? managedPs.kept : {};
        if (has(mk, 'assigned_modifier_groups')) continue;
        setCol('items', i, 'assigned_modifier_groups', listOf(i.assigned_modifier_groups).filter((a) => gidOf(a) !== vg.id), { productId: managedPs.product_id, groupId: gid });
      }
      if (own.length) problem('group_used_by_own', 'warn', `"${g.name}" stays on ${own.length} of this site's own product${own.length === 1 ? '' : 's'} (not in the Multi site menu): ${own.slice(0, 3).join(', ')}${own.length > 3 ? ' and more' : ''}.`, meta);
      lines.push({ table: 'groups', id: vg.id, column: '(off products)', before: null, after: g.name, groupId: gid });
      return;
    }

    // The group's own columns.
    const fieldTouched = (f) => tg.op === 'create' || tg.fields.has(f) || tgs.keptCleared.has(f);
    const u0 = {};
    const consider = (col, value, mirror = null) => {
      if (!fieldTouched(col) || keptBlocks(col)) return;
      if (sameValue(vg[col], value)) return;
      if (col === 'name' && sameText(vg[col], value)) return;
      u0[col] = value;
      lines.push({ table: 'groups', id: vg.id, column: col, before: clone(vg[col]), after: clone(value), groupId: gid });
      vg[col] = value;
      // min_select and max_select mirror min and max, as Menu Manager writes them (only with them).
      if (mirror) { u0[mirror] = value; vg[mirror] = value; }
    };
    consider('name', g.name || 'Options');
    consider('min', Number(g.min ?? 0), 'min_select');
    consider('max', Number(g.max ?? 1), 'max_select');
    consider('selection_type', g.selection_type || 'single');
    if (Object.keys(u0).length) Object.assign(groupOp(vg).set, u0);

    // Its options, one by one.
    const { rows, legacy } = optionsOf(g);
    if (legacy) return;                         // before the one time refresh: options are the site's
    const entries = listOf(vg.options).map((e) => (e && typeof e === 'object' ? { ...e } : e));
    let orderTouched = false;
    for (const o of rows) {
      const to = T.options.get(o.id) || null;
      const tos = T.optionSites.get(`${o.id}|${loc}`) || null;
      // Only a real reorder (sort_order updates on options already there) moves a site's options:
      // a new option is placed by its own add, so a site that orders its options its own way keeps
      // that order (17 Oct verification).
      if (to?.op === 'update' && to.fields.has('sort_order')) orderTouched = true;
      if (!to && !tos && tg.op !== 'create') continue;
      const os = osBy.get(o.id) || null;
      const kept2 = optionKept(os);
      const cleared = tos?.keptCleared || new Set();
      const keptB = (k) => has(kept2, k) && !cleared.has(k);
      const touchedF = (f) => to?.op === 'create' || to?.fields.has(f) || tos?.fields.has(f) || tos?.op === 'create';
      const active = optionActive(o, os, g);
      let vid = os?.venue_option_id || null;
      let entry = vid ? entries.find((e) => e && e.id === vid) : null;
      // Only an option that is ON here adopts an entry: one that is off (no row) leaves it alone, so
      // central never records it on while the same pass drops it (drift reports it instead).
      if (!vid && active) {
        // An entry that already carries this option's own id is adopted, never doubled (unless
        // another option of the group holds that id here).
        const held = heldByOthers(o);
        const mine = entries.find((e) => e && !held.has(e.id) && (e.id === newOptionId(o.id) || e.id === longOptionId(o.id)));
        if (mine) { entry = mine; vid = mine.id; W.maps.options.push({ option_id: o.id, venue_option_id: vid }); if (os) osBy.set(o.id, { ...os, venue_option_id: vid }); }
      }
      const name = keptB('name') ? kept2.name : (o.name ?? 'Option');
      if (active && entry) {
        const set = {};
        const unset = [];
        if (touchedF('price') || touchedF('active')) {
          const want = os && os.price != null ? Number(os.price) : Number(o.price ?? 0);
          if (!samePrice(entry.price, want)) set.price = want;
        }
        if ((touchedF('name') || cleared.has('name')) && !keptB('name') && entry.name !== name && !sameText(entry.name, name)) set.name = name;
        if ((touchedF('product_id') || cleared.has('item_link')) && !keptB('item_link')) {
          if (o.product_id) {
            const iid = ensureSubItem(o.product_id, name);
            if (iid && entry.itemId !== iid) set.itemId = iid;
          } else if (has(entry, 'itemId')) unset.push('itemId');
        }
        if ((touchedF('sub_group_id') || cleared.has('sub_group')) && !keptB('sub_group')) {
          if (o.sub_group_id) {
            const sg = ensureGroup(o.sub_group_id, name);
            if (sg && entry.subGroupId !== sg) set.subGroupId = sg;
          } else if (has(entry, 'subGroupId')) unset.push('subGroupId');
        }
        if (Object.keys(set).length || unset.length) {
          const before = { ...entry };
          Object.assign(entry, set);
          for (const k of unset) delete entry[k];
          groupOp(vg).options.push({ op: 'patch', id: entry.id, set, ...(unset.length ? { unset } : {}) });
          lines.push({ table: 'groups', id: vg.id, column: 'option', optionId: o.id, before: { name: before.name, price: before.price }, after: { name: entry.name, price: entry.price }, groupId: gid, keys: [...Object.keys(set), ...unset] });
        }
      } else if (active && !entry) {
        const id = vid || freeOptionId(o, entries);
        if (!id) { problem('id_taken', 'block', `The id for option "${o.name}" in "${g.name}" is already taken at this site.`, meta); continue; }
        const e = buildEntry(o, os, id, false);
        if (!e) continue;
        // Its place: right after the option before it in the Multi site menu's order that is here,
        // else right before the next one that is here, else at the end.
        const idx = rows.indexOf(o);
        const here = (x) => { const xv = osBy.get(x.id)?.venue_option_id || null; return xv && entries.some((en) => en && en.id === xv) ? xv : null; };
        let after = null, beforeId = null;
        for (let j = idx - 1; j >= 0 && !after; j--) after = here(rows[j]);
        if (!after) for (let j = idx + 1; j < rows.length && !beforeId; j++) beforeId = here(rows[j]);
        const at = after ? entries.findIndex((en) => en && en.id === after) + 1 : beforeId ? entries.findIndex((en) => en && en.id === beforeId) : entries.length;
        entries.splice(at, 0, e);
        groupOp(vg).options.push({ op: 'add', entry: e, after, before: after ? null : beforeId });
        if (os?.venue_option_id !== id) { W.maps.options.push({ option_id: o.id, venue_option_id: id }); osBy.set(o.id, { ...(os || { option_id: o.id, location_id: loc, active: true, price: null, kept: {} }), venue_option_id: id }); }
        lines.push({ table: 'groups', id: vg.id, column: '(option added)', optionId: o.id, before: null, after: { name: e.name, price: e.price }, groupId: gid });
      } else if (!active && entry) {
        const i = entries.indexOf(entry);
        entries.splice(i, 1);
        groupOp(vg).options.push({ op: 'drop', id: entry.id });
        lines.push({ table: 'groups', id: vg.id, column: '(option off)', optionId: o.id, before: { name: entry.name, price: entry.price }, after: null, groupId: gid });
      }
    }
    // Order: only when an order change is staged. The Multi site menu's options take the places its
    // options already hold, in its order; options the Multi site menu does not know keep their places.
    if (orderTouched) {
      const want = [];
      for (const o of rows) {
        const id = osBy.get(o.id)?.venue_option_id || null;
        if (id && entries.some((e) => e && e.id === id) && !want.includes(id)) want.push(id);
      }
      const slots = entries.map((e, i) => (e && want.includes(e.id) ? i : -1)).filter((i) => i >= 0);
      const now = slots.map((i) => entries[i].id);
      if (!sameValue(now, want)) {
        const byId = new Map(slots.map((i) => [entries[i].id, entries[i]]));
        slots.forEach((slot, k) => { entries[slot] = byId.get(want[k]); });
        groupOp(vg).options.push({ op: 'order', ids: want });
        lines.push({ table: 'groups', id: vg.id, column: '(option order)', before: now, after: want, groupId: gid });
      }
    }
    if (groupUpd.has(vg.id)) vg.options = entries;
  }

  // ── 6. Routing for the categories this plan creates (review blocker 1) ────
  const routingRow = applied.printRouting;
  const hasCentres = listOf(routingRow?.centres).length > 0;
  for (const nc of newCategories) {
    if (!hasCentres) { problem('no_print_centres', 'warn', `This site has no printers or kitchen screens set up, so "${nc.label}" prints nowhere.`, { categoryId: nc.categoryId }); continue; }
    if (centresFor(nc.venueCategoryId, routingRow, parentOf()).length) continue;      // a parent routes
    const c = catById.get(nc.categoryId);
    const likeVid = c?.route_like_id ? venueCatOf(c.route_like_id) : null;
    const centreIds = likeVid ? centresFor(likeVid, routingRow, parentOf()) : [];
    if (!centreIds.length) {
      // A brand new site (this publish makes its menu) sells nothing yet, so its printers are set
      // up there before it opens: a warning. A site that already has a menu is trading: blocking.
      if (W.menus.insert.length) problem('new_category_unrouted_new_site', 'warn', `"${nc.label}" is not sent to any printer or kitchen screen at this new site yet. Set it up in Back Office, Printers, before the site opens.`, { categoryId: nc.categoryId });
      else problem('new_category_unrouted', 'block', `"${nc.label}" is new at this site and would print nowhere. In Review and publish, pick which category it prints like, so its tickets reach the right printer.`, { categoryId: nc.categoryId });
      continue;
    }
    for (const cid of centreIds) {
      routingRow.routing = routingRow.routing || {};
      const r = routingRow.routing[cid] = routingRow.routing[cid] || { assignedCategories: [], excludedItems: [] };
      r.assignedCategories = listOf(r.assignedCategories);
      if (!r.assignedCategories.includes(nc.venueCategoryId)) r.assignedCategories.push(nc.venueCategoryId);
      W.routing.push({ centre_id: cid, category_id: nc.venueCategoryId });
    }
  }

  // ── 7. A group on the Multi site menu's products here that a site's own products use too ──
  for (const vgid of writtenGroups) {
    if (W.groups.insert.some((r) => r.id === vgid)) continue;
    const gid = [...groupSite.values()].find((x) => x.venue_group_id === vgid)?.group_id;
    const own = applied.items.filter((i) => i && i.archived === false && listOf(i.assigned_modifier_groups).some((a) => gidOf(a) === vgid)
      && ![...psBy.values()].some((x) => x.venue_item_id === i.id));
    if (own.length) {
      const g = groupById.get(gid);
      problem('group_shared_with_own', 'warn', `"${g?.name || 'This option group'}" is also used by ${own.length} of this site's own product${own.length === 1 ? '' : 's'} (not in the Multi site menu). ${own.length === 1 ? 'It gets' : 'They get'} this change too.`, { groupId: gid });
    }
  }

  // ── 8. A site with no default menu, once one of the other menus has a category (5.12.116) ──
  // A POS, kiosk or online page with no menu picked shows the default menu, else whichever of the
  // site's always on menus comes first (lib/menus/resolveActiveMenu.js). So the first time this
  // Multi site menu puts a category on one of its other menus at a site that has NO default menu, its
  // main menu becomes the default there: nothing a guest or a server sees may switch to Catering.
  // A site that has a default menu (its own choice) is never touched.
  if (putOnExtra && !applied.menus.some((m) => m && m.is_active !== false && m.is_default === true)) {
    const mainRow = menuById.get(venueMenuId);
    const fresh = W.menus.insert.find((r) => r.id === venueMenuId);
    if (fresh) { fresh.is_default = true; if (mainRow) mainRow.is_default = true; }
    else if (mainRow && mainRow.is_active !== false) setCol('menus', mainRow, 'is_default', true, { defaultGuard: true });
  }

  // ── 9. One name, one item at a site (15 Dec 2026; src/lib/menuRules.js rule 12) ──
  // No two live items at a site share a name: products and sub items alike (sizes, spacers and
  // archived items are left out). Hot Chick & Twisted Burger had two sub items both called "Hot
  // Chick Miso Mayo", and an option showed the other one's picture. A publish may not MAKE such a
  // pair: a row it adds here (a product, or a sub item an option needs), renames, brings back or
  // turns into an item, whose name another live item here already has (one of the site's own, or
  // another Multi site menu product). Two items that shared a name before this publish are left as
  // they are (Back Office lists them for the site to rename). Blocks with words; nothing is written.
  // RELEASE: the Review and publish screen runs this in the browser as soon as the web app deploys,
  // but a scheduled or server run only has it once msm-publish is redeployed (edge functions are
  // deployed by hand, from the merged commit; then scripts/check-deploys.mjs).
  {
    const byKey = new Map();
    for (const r of applied.items) {
      if (!inItemNameRule(r)) continue;
      const k = itemNameKey(r);
      if (!k) continue;
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(r);
    }
    const productOf = (id) => { for (const x of psBy.values()) if (x.venue_item_id === id) return productById.get(x.product_id) || null; return null; };
    const said = new Set();
    for (const id of [...insertedItems, ...nameTouched]) {
      const r = vItemById.get(id);
      if (!inItemNameRule(r)) continue;
      const k = itemNameKey(r);
      const same = byKey.get(k) || [];
      if (same.length < 2 || said.has(k)) continue;
      said.add(k);
      const other = same.find((x) => x.id !== id);
      const p = productOf(id);
      const otherP = productOf(other.id);
      const shown = String(r.menu_name || r.name || '').trim();
      const mine = p ? pname(p) : shown;
      const words = otherP
        ? `Two products in the Multi site menu would both be called "${shown}" at this site. Two items at one site cannot share a name. Rename one of them in the Multi site menu, then publish again. Nothing was changed.`
        : `This site already has its own "${String(other.menu_name || other.name || '').trim()}" (not in the Multi site menu), and this publish would add "${mine}" with the same name. Two items at one site cannot share a name. Bring the site's own one in from the Sites tab and link it, or rename one of them, then publish again. Nothing was changed.`;
      problem('name_taken', 'block', words, { productId: p ? p.id : null, venueItemId: id, otherVenueItemId: other.id });
    }
  }

  return finish(false);

  function finish(noSite) {
    // 30 Dec 2026: no ordering screen shows a nested group inside a nested group. A publish that
    // would give this site one (a site's own Then ask it kept, or its own group opening a group
    // head office now nests further) is stopped here, at this site, in words.
    if (!noSite) {
      for (const c of newChains(listOf(V.groups), applied.groups)) {
        problem('nested_too_deep', 'block', `${chainWords(c)} ${NESTED_WORDS.refused} Set "Then ask" (or the site's own nested group) on "${c.parentName}" or on "${c.childName}" to nothing, then publish again.`);
      }
    }
    for (const [table, map] of Object.entries(upd)) for (const u of map.values()) W[table].update.push(u);
    for (const u of groupUpd.values()) if (Object.keys(u.set).length || u.options.length) W.groups.update.push(u);
    const counts = countLines(lines, W);
    const empty = !W.menus.insert.length && !W.menus.update.length && !W.categories.insert.length && !W.categories.update.length
      && !W.items.insert.length && !W.items.update.length && !W.links.insert.length && !W.links.delete.length
      && !W.groups.insert.length && !W.groups.update.length && !W.routing.length
      && !W.maps.options.length && !W.maps.items.length;
    return {
      locationId: loc, notAtSite: noSite, writes: W, applied, lines, problems, counts, newCategories, adoptedCategories,
      insertedItemIds: [...insertedItems], writtenItemIds: [...writtenItems], writtenGroupIds: [...writtenGroups], venueMenuId, empty,
      // 5.12.116: every menu at this site the Multi site menu manages (its main one, its other menus here).
      menuIds: noSite || !venueMenuId || !menusRead ? [] : [...managedMenuIds()],
      // 5.12.130: the copies publish made for an other menu that has since been REMOVED, with
      // nothing left on them once this plan is applied. The publish function deletes them after
      // the site's rows are written (Peter, 28 Nov 2026: a second "POS" menu sat at four sites).
      // Only a menu publish itself made (its id says so): never a menu the site made.
      spareMenus: noSite || !venueMenuId || !menusRead ? [] : spareMenuIds(),
      // 5.12.145: the site's copies of categories REMOVED from the Multi site menu that are empty
      // once this plan is applied (no product of any kind in them, no category under them). The
      // publish function deletes them, so a removed category is gone from every list at the site
      // (Peter, 28 Nov 2026: "it removes it but doesnt delete it from drop downs").
      spareCategories: noSite || !venueMenuId || !menusRead ? [] : spareCategoryIds(),      // a plan that stopped early has read nothing
      managedItemIds: [...psBy.values()].map((x) => x.venue_item_id).filter(Boolean),
    };
  }
}

function countLines(lines, W) {
  const c = {
    prices: 0, newProducts: 0, newSizes: 0, subItems: 0, turnedOn: 0, turnedOff: 0, renamed: 0, other: 0,
    categoriesNew: W.categories.insert.length, categoriesOff: W.links.delete.length, categories: 0,
    groupsNew: W.groups.insert.length, groups: 0, vat: 0,
  };
  // One VAT change per product row, however many of its VAT values move in one write (17 Oct
  // recheck: a new rate over an old profile copy clears the copy in the same write, which read as
  // "2 VAT changes" for one product).
  const vatRows = new Set();
  for (const l of lines) {
    if (l.table === 'groups') { if (l.column !== '(new)') c.groups++; continue; }
    // A category edit (name, colour, under) counts, so the site never says "Nothing changes here"
    // beside a line (17 Oct verification). Off and back on the menu are counted by their links.
    if (l.table === 'categories') { if (l.column !== '(new)' && l.column !== 'menu_id') c.categories++; continue; }
    if (l.table !== 'items') continue;
    if (l.column === '(new)') { if (l.subItemFor) c.subItems++; else if (l.parentName) c.newSizes++; else c.newProducts++; continue; }
    if (l.column.startsWith('pricing.')) c.prices++;
    else if (l.column.startsWith('tax_overrides.') || l.column === 'tax_profile_id' || l.column === 'tax_rate_id') { if (!vatRows.has(l.id)) { vatRows.add(l.id); c.vat++; } }
    else if (l.column === 'archived') { if (l.after === false) c.turnedOn++; else c.turnedOff++; }
    else if (['name', 'menu_name'].includes(l.column)) c.renamed++;
    else c.other++;
  }
  return c;
}

/** "12 prices, 3 new products" for one site's counts (empty string when nothing). */
export function countsWords(counts) {
  const c = counts || {};
  const parts = [];
  const n = (k, one, many) => { if (c[k]) parts.push(`${c[k]} ${c[k] === 1 ? one : many}`); };
  n('prices', 'price', 'prices');
  n('newProducts', 'new product', 'new products');
  n('newSizes', 'new variant', 'new variants');
  n('subItems', 'sub item added', 'sub items added');
  n('turnedOn', 'turned on', 'turned on');
  n('turnedOff', 'turned off', 'turned off');
  n('renamed', 'renamed', 'renamed');
  n('categoriesNew', 'new category', 'new categories');
  n('categoriesOff', 'category off the menu', 'categories off the menu');
  n('categories', 'category change', 'category changes');
  n('groupsNew', 'new option group', 'new option groups');
  n('groups', 'option group change', 'option group changes');
  n('vat', 'VAT change', 'VAT changes');
  n('other', 'other change', 'other changes');
  return parts.join(', ');
}

// Plain words for the columns publish writes (17 Oct verification: never a raw column name, id,
// web address or true/false in the preview a manager checks before publishing).
const TEXT_WORDS = { name: 'name', menu_name: 'name on the POS', receipt_name: 'receipt name', kitchen_name: 'kitchen ticket name', description: 'description', item_code: 'item code' };
const TYPE_WORDS = { simple: 'a simple product', modifiable: 'a product with options', variants: 'a product with variants', subitem: 'a sub item', combo: 'a Combo' };
const PRICE_LABEL = { dineIn: 'eat in', takeaway: 'takeaway', collection: 'collection', delivery: 'delivery', driveThru: 'drive thru' };
const quoteText = (v) => {
  const t = v == null ? '' : String(v).trim();
  if (!t) return 'blank';
  return `"${t.length > 40 ? `${t.slice(0, 40)}...` : t}"`;
};
const groupIdsOf = (v) => listOf(v).map(gidOf).filter(Boolean);
const nameList = (ids, names, word) => {
  const known = ids.map((id) => names[id]).filter(Boolean);
  if (!known.length) return ids.length === 1 ? `an ${word}` : `${ids.length} ${word}s`;
  return known.length > 2 ? `${known.slice(0, 2).join(', ')} and ${known.length - 2} more` : known.join(' and ');
};

/**
 * A price line in words. A blank order type price follows the Standard price.
 *   "Latte: 2.80 to 2.95", "Flat white (takeaway): now 3.10 (was the Standard price)"
 */
export function priceLineWords(who, key, before, after) {
  const label = key === 'base' ? '' : ` (${PRICE_LABEL[key] || 'order type'})`;
  const blank = key === 'base' ? 'no price' : 'the Standard price';
  if (before == null && after == null) return `${who}${label}: ${blank}`;
  if (before == null) return `${who}${label}: now ${money2(after)} (was ${blank})`;
  if (after == null) return `${who}${label}: back to ${blank} (was ${money2(before)})`;
  return `${who}${label}: ${money2(before)} to ${money2(after)}`;
}

/** One line in plain words: "Latte: 2.80 to 2.95". names maps ids (central and this site's) to names. */
export function lineWords(line, names = {}) {
  const who = names[line.productId] || names[line.groupId] || names[line.id] || 'A product';
  if (line.column === '(new)') {
    if (line.table === 'categories') return `New category: ${line.after}`;
    if (line.table === 'menus') return `New menu at this site: ${line.after}`;
    if (line.table === 'groups') return `New option group here: ${line.after}`;
    if (line.subItemFor) return `${line.after}: added here as a sub item for "${line.subItemFor}"`;
    const nm = line.parentName ? `${line.parentName}, ${line.after}` : line.after;
    return `${nm}: new here${line.price != null ? ` at ${money2(line.price)}` : ''}`;
  }
  if (line.column === '(off menu)') return `${names[line.categoryId] || 'A category'}: taken off the ${line.menuName ? `${line.menuName} menu` : 'menu'}`;
  if (line.column === '(on menu)') return `${names[line.categoryId] || 'A category'}: ${line.menuName ? `now on the ${line.menuName} menu` : 'back on the menu'}`;
  if (line.table === 'menus' && line.column === 'is_default') return `${names[line.id] || 'The main menu'}: now this site's default menu, so a POS with no menu picked stays on it`;
  if (line.table === 'categories') {
    const c = `Category ${names[line.categoryId] || names[line.id] || ''}`.trim();
    if (line.column === 'label') return `Category ${line.before || names[line.categoryId] || ''}: renamed to ${quoteText(line.after)}`;
    if (line.column === 'parent_id') return line.after ? `${c}: now under ${names[line.after] || 'another category'}` : `${c}: now a top level category`;
    if (line.column === 'menu_id' && line.several) return `${c}: ${line.after ? `now on the ${line.menuName || 'other'} menu` : `taken off the ${line.menuName || ''} menu`.replace('  ', ' ')}`;
    if (line.column === 'menu_id') return `${c}: ${line.after ? 'back on the menu' : 'taken off the menu'}`;
    if (line.column === 'sort_order') return `${c}: moves in the menu`;
    const w = { color: 'colour', icon: 'icon', image: 'photo', accounting_group: 'accounting group', default_course: 'course' }[line.column];
    return `${c}: ${w || 'details'} change${w ? 's' : ''}`;
  }
  if (line.column.startsWith('pricing.')) return priceLineWords(who, line.column.slice(8), line.before, line.after);
  if (line.column.startsWith('tax_overrides.')) {
    const k = line.column.slice(14);
    const to = line.after === undefined ? 'now the same as the product' : line.after === null ? "becomes the site's default VAT" : `becomes ${names[line.after] || 'another rate'}`;
    return `${who}: ${TAX_KEY_LABEL[k] || 'order type'} VAT ${to}`;
  }
  if (line.column === 'tax_profile_id' && line.profileSet) return `${who}: tax becomes this site's "${line.profileSet}" profile`;
  if (line.column === 'tax_profile_id' && line.profileOff) return `${who}: follows this site's own tax again`;
  if (line.column === 'tax_profile_id') {
    return line.after == null
      ? `${who}: the POS now charges the VAT set here. Until now an old tax profile hid it.`
      : `${who}: its old tax profile is put back`;
  }
  if (line.column === 'archived') return `${who}: ${line.after ? 'turned off' : 'turned on'}`;
  if (line.table === 'groups') {
    const g = names[line.groupId] || 'An option group';
    if (line.column === 'option') {
      const b = line.before || {}, a = line.after || {};
      if (b.price !== a.price) return `${g}, ${a.name || b.name || 'an option'}: ${money2(b.price)} to ${money2(a.price)}`;
      if (b.name !== a.name) return `${g}: ${b.name || 'an option'} renamed to ${a.name}`;
      return `${g}, ${a.name || 'an option'}: changed`;
    }
    if (line.column === '(option added)') return `${g}: ${line.after?.name || 'an option'} added (${money2(line.after?.price)})`;
    if (line.column === '(option off)') return `${g}: ${line.before?.name || 'an option'} turned off here`;
    if (line.column === '(option order)') return `${g}: options in a new order`;
    if (line.column === '(off products)') return `${g}: taken off the Multi site menu's products here`;
    if (line.column === 'min' || line.column === 'max') return `${g}: customers now choose ${line.column === 'min' ? 'at least' : 'up to'} ${line.after}`;
    if (line.column === 'selection_type') return `${g}: ${{ single: 'one choice', multiple: 'several choices', multiple_once: 'several choices, each option only once', quantity: 'the same choice more than once' }[line.after] || 'choices changed'}`;
    if (line.column === 'name') return `${g}: renamed to ${line.after}`;
    return `${g}: changed`;
  }
  const col = line.column;
  if (TEXT_WORDS[col]) return `${who}: ${TEXT_WORDS[col]} ${quoteText(line.before)} to ${quoteText(line.after)}`;
  if (col === 'cat') return line.after ? `${who}: moves to ${names[line.after] || 'another category'}` : `${who}: taken out of its category`;
  if (col === 'cats') return `${who}: extra categories change`;
  if (col === 'parent_id') return line.after ? `${who}: now a variant of ${names[line.after] || 'another product'}` : `${who}: no longer a variant`;
  if (col === 'tax_rate_id') return line.after ? `${who}: VAT rate becomes ${names[line.after] || 'another rate'}` : `${who}: no VAT rate`;
  if (col === 'image') return `${who}: ${line.before == null || line.before === '' ? 'photo added' : line.after == null || line.after === '' ? 'photo removed' : 'photo changes'}`;
  if (col === 'type') return `${who}: now ${TYPE_WORDS[line.after] || 'another kind of product'}`;
  if (col === 'sold_alone') return `${who}: ${line.after ? 'now also sold on its own' : 'now only used as an option'}`;
  if (col === 'allergens') return `${who}: allergens change`;
  if (col === 'tags') return `${who}: dietary tags change`;
  if (col === 'visibility' && line.shownOn) return `${who}: ${line.shownOn === 'shown everywhere' ? 'no longer hidden by head office' : `now ${line.shownOn.charAt(0).toLowerCase()}${line.shownOn.slice(1)}`}${line.asOption ? ' as an option' : ''}`;
  if (col === 'visibility' && line.soldAs) return `${who}: ${line.soldAs === 'sold on every order type' ? 'now sold on every order type' : `now ${line.soldAs.charAt(0).toLowerCase()}${line.soldAs.slice(1)}`}`;
  if (col === 'visibility') return `${who}: where it shows changes`;
  if (col === 'assigned_modifier_groups') {
    const b = groupIdsOf(line.before), a = groupIdsOf(line.after);
    const added = a.filter((id) => !b.includes(id));
    const gone = b.filter((id) => !a.includes(id));
    const parts = [];
    if (added.length) parts.push(`now asks ${nameList(added, names, 'option group')}`);
    if (gone.length) parts.push(`no longer asks ${nameList(gone, names, 'option group')}`);
    return `${who}: ${parts.length ? parts.join('; ') : 'option groups in a new order'}`;
  }
  // 5.12.124: a Combo's steps as this site gets them.
  if (col === 'combo') return comboStepsOf(line.after).length ? `${who}: its steps here are ${stepsSummary(line.after)}` : `${who}: its steps are taken away here`;
  return `${who}: changed`;
}

/** Is this KEPT column one msmModel allows? (kept rows from the database are checked) */
export const isKeptColumn = (k) => KEPT_COLUMNS.includes(k);

export { toPence };
