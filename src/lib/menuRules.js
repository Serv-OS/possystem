/**
 * menuRules.js: ONE place for the menu rules every ordering screen must agree on. The till
 * (POSSurface, BarSurface, InlineItemFlow), the kiosk (both designs, lib/kioskMenu.js and
 * lib/kioskOptionGroups.js) and online ordering (OnlineItemSheet) all read these.
 *
 * Pure, NO imports, so node:test can load it. menuRules.test.js holds the rules, and
 * menuRulesUsage.test.js fails if a screen goes back to its own copy.
 *
 * WHY (15 Sep 2026, Provo): the kiosk kept its own copy of these rules from v5.3.1 and got
 * them wrong, so it disagreed with the till. Option only sub items (No Ice) showed as
 * products, sizes showed no options (it read the main product), Milk was optional (it read an
 * old per item "min 0" copy instead of the Milk group, which is required) and Cooking
 * preference was always required (the till only requires it when it is set to required).
 * The main product options came from Back Office: the Flow tab's "Add to flow" box saved to the
 * main product of an item with sizes (fixed in v5.8.70, rule 5 moves what is already there).
 */

// The store shape (camelCase) wins; a raw DB row (snake_case) is read when it is missing.
const field = (row, camel, snake) => (row?.[camel] !== undefined ? row[camel] : row?.[snake]);

/**
 * 1. PRODUCTS. A sub item that is not sold alone is only ever an option (No Ice in Soft
 * Drinks Options). It is never a product on a grid, search, rail or count. Items of any other
 * type are not hidden by this rule. The till's rule exactly: type 'subitem' and not soldAlone.
 */
export function isOptionOnlyItem(item) {
  if (!item || item.type !== 'subitem') return false;
  return !field(item, 'soldAlone', 'sold_alone');
}

/** The group id an assignment points at: a plain id, or { groupId } or { id }. */
export function assignmentGroupId(assignment) {
  if (typeof assignment === 'string') return assignment || null;
  if (!assignment || typeof assignment !== 'object') return null;
  return assignment.groupId || assignment.id || null;
}

/**
 * 2. SIZE OPTIONS. Options belong on SIZES. When a size is picked, its own options are used;
 * only a size with none uses the main product's (older menus). Modifier groups and instruction
 * groups are decided separately. Callers pass the lists they count, for example only groups
 * that still exist, as the till does. Returns one of the two arrays as it was given.
 */
export function sizeOrMainOptions(sizeOptions, mainOptions) {
  const own = Array.isArray(sizeOptions) ? sizeOptions : [];
  if (own.length > 0) return own;
  return Array.isArray(mainOptions) ? mainOptions : [];
}

/**
 * 3. MODIFIER GROUP RULES come from the GROUP (Back Office, Modifier groups), never from a
 * copy saved on an item. Old menus carry per item { min, max } copies (the Latte and Cappucino
 * sizes say min 0 while the Milk group says required). The till and Back Office never read
 * them. Returns the group's own minimum picks (0 when optional).
 */
export function modifierGroupMin(group) {
  const n = Number(group?.min ?? 0);
  return n > 0 ? n : 0;
}

/** True when the group needs at least one pick, read from the group itself. */
export function modifierGroupRequired(group) {
  return modifierGroupMin(group) > 0;
}

/**
 * 4. INSTRUCTION GROUPS (Cooking preference): the item's assignment min when it sets one,
 * else the group's, else 0 (optional). Back Office's Flow tab required toggle writes the
 * assignment min. Returns the minimum picks (0 when optional).
 */
export function instructionGroupMin(assignment, group) {
  const own = assignment && typeof assignment === 'object' ? assignment.min : undefined;
  const n = Number(own ?? group?.min ?? 0);
  return n > 0 ? n : 0;
}

const hasList = (v) => Array.isArray(v) && v.length > 0;

/**
 * 5. OPTIONS LEFT ON A MAIN PRODUCT WITH SIZES. Back Office only saves options to sizes. An
 * item that still has options on its main product (set before it had sizes, or through the
 * old Flow tab box) has them moved: every size with none of that kind gets a copy, and the
 * main product is cleared. What the till, kiosk and online show stays the same, because a
 * size with none already used the main product's (rule 2).
 * main   the main product (store shape: assignedModifierGroups, assignedInstructionGroups)
 * sizes  its live sizes (not archived)
 * Returns { mainPatch, sizePatches: [{ id, patch }] }, or null when there is nothing to move
 * (no sizes, or nothing on the main product).
 */
export function moveMainProductOptions(main, sizes) {
  const live = (Array.isArray(sizes) ? sizes : []).filter(s => s && s.id != null);
  if (!main || live.length === 0) return null;
  const mainMods = field(main, 'assignedModifierGroups', 'assigned_modifier_groups');
  const mainInst = field(main, 'assignedInstructionGroups', 'assigned_instruction_groups');
  if (!hasList(mainMods) && !hasList(mainInst)) return null;
  const sizePatches = [];
  for (const s of live) {
    const patch = {};
    if (hasList(mainMods) && !hasList(field(s, 'assignedModifierGroups', 'assigned_modifier_groups'))) {
      patch.assignedModifierGroups = mainMods.map(a => (a && typeof a === 'object' ? { ...a } : a));
    }
    if (hasList(mainInst) && !hasList(field(s, 'assignedInstructionGroups', 'assigned_instruction_groups'))) {
      patch.assignedInstructionGroups = mainInst.map(a => (a && typeof a === 'object' ? { ...a } : a));
    }
    if (Object.keys(patch).length) sizePatches.push({ id: s.id, patch });
  }
  return { mainPatch: { assignedModifierGroups: [], assignedInstructionGroups: [] }, sizePatches };
}

const isFlag = (v) => v === true || v === false;

/**
 * 6. SOLD ALONE WHEN NOBODY CHOSE. A real true or false is a person's choice and is returned
 * untouched (the store shape first, then the raw row). When the flag is missing or null the
 * answer comes from the type: a sub item is NOT sold alone, every other type IS.
 *
 * WHY (17 Sep 2026): every writer used "?? true". Back Office makes a sub item by adding a
 * plain item and then tapping the "Sub item" chip, so the flag was never set in memory, the
 * full row save wrote sold_alone = true, and after a refresh "Sold alone" looked like it had
 * switched itself on (the sub item became a product on the till, kiosk and online).
 * The answer can NOT be false for everything: online ordering and the HubRise catalog hide ANY
 * item whose sold_alone is false, whatever its type, so a plain product must stay true.
 * Every writer of menu_items.sold_alone calls this. menuRulesUsage.test.js checks that.
 */
export function resolveSoldAlone(item) {
  if (isFlag(item?.soldAlone)) return item.soldAlone;
  if (isFlag(item?.sold_alone)) return item.sold_alone;
  return item?.type !== 'subitem';
}

/**
 * 7. SOLD ALONE WHEN THE TYPE CHANGES. Only a real change of type INTO or OUT OF 'subitem'
 * counts, and only when the same edit did not set Sold alone itself (a choice always wins).
 *   into sub item    Sold alone goes OFF. It is then an option only, hidden from the till,
 *                    kiosk, online and the delivery apps, like any other sub item.
 *   out of sub item  Sold alone goes ON. Only sub items have a Sold alone switch, so a plain
 *                    product left at false would be hidden online with no way to fix it.
 *                    This also undoes a wrong tap on the "Sub item" chip.
 * An item that already is a sub item is never touched by a save. Visibility and category are
 * left alone: there is no screen to put visibility back.
 * current  the item as it is now (store shape or raw row)
 * patch    the edit about to be applied
 * Returns the fields to add to the edit: { soldAlone } or {}.
 */
export function soldAlonePatchForTypeChange(current, patch) {
  if (!current || !patch || typeof patch !== 'object' || !('type' in patch)) return {};
  if (isFlag(patch.soldAlone) || isFlag(patch.sold_alone)) return {};
  const wasSub = current.type === 'subitem';
  const isSub = patch.type === 'subitem';
  if (wasSub === isSub) return {};
  return { soldAlone: !isSub };
}

/**
 * Rule 8. A name index of sub items for modifier options that are not linked by id.
 * Keyed on every name alias (name, menu, receipt, kitchen), lower case, first match wins.
 *   soldAloneOnly true   only sub items that are also sold alone (pictures and descriptions:
 *                        a sub item that is only an option is not curated for customers)
 *   soldAloneOnly false  every sub item (allergens, 86 and stock: these must apply to an
 *                        option whatever its Sold alone switch says)
 *   shownOnly true       only the name the POS button shows (menu name, else name). Rule 11
 *                        asks this first, so a kitchen or receipt name never beats another
 *                        sub item's own name (15 Dec 2026 review).
 * Archived rows are skipped. Reads camelCase and snake_case shapes.
 */
export function subitemNameIndex(items, { soldAloneOnly = false, shownOnly = false } = {}) {
  const map = new Map();
  for (const it of (items || [])) {
    if (!it || it.archived || it.type !== 'subitem') continue;
    if (soldAloneOnly && !resolveSoldAlone(it)) continue;
    const names = shownOnly
      ? [it.menuName || it.menu_name || it.name]
      : [it.name, it.menuName, it.menu_name, it.receiptName, it.receipt_name, it.kitchenName, it.kitchen_name];
    for (const raw of names) {
      if (!raw) continue;
      const key = String(raw).trim().toLowerCase();
      if (key && !map.has(key)) map.set(key, it);
    }
  }
  return map;
}

/**
 * Rule 9. CATEGORIES. A category whose rows are all option only sub items (rule 1) is not a
 * category for sale: nothing in it can be rung up, so the till, the bar screen, the phone, the
 * kiosk, online, QR and catering leave it out. The category and every category under it are
 * counted together, so a parent whose sub categories hold only options goes too.
 *
 * A category with nothing in it at all is left alone: it shows as it always did, so only the
 * categories that read as empty because of rule 1 change.
 *
 * WHY (Peter, 2 Nov 2026): the importer makes add ons as sub items in their own section
 * (Cheeses), and the Multi site menu brings a site's option groups in the same way. "When a
 * category is empty and just has sub items that cant be sold alone we should hide the category
 * from the POS kiosk etc." The kiosk (lib/kioskMenu.js), online, QR and catering already
 * dropped such a section; the till, bar and phone showed an empty tile.
 *
 * Returns the Set of category ids to leave out. Reads camelCase and snake_case shapes, items in
 * a category through cat or cats. Archived rows and size rows (a parent id) are not counted.
 */
// 5.12.116: opts.hiddenOn names a "Visible on" switch ('pos'). A product with that switch off is
// not on that screen, so it counts like an option only row: a category whose every product is
// hidden on the POS (head office's Shows on, or the site's own switch) is left off the POS too,
// as the kiosk and online already leave it off. No opts: exactly as before.
export function optionOnlyCategoryIds(categories, items, opts = {}) {
  const cats = (Array.isArray(categories) ? categories : []).filter(Boolean);
  const rows = new Map();   // category id -> { all, sellable }
  const bump = (id, sellable) => {
    if (id == null) return;
    const r = rows.get(id) || { all: 0, sellable: 0 };
    r.all += 1;
    if (sellable) r.sellable += 1;
    rows.set(id, r);
  };
  for (const it of (Array.isArray(items) ? items : [])) {
    if (!it || it.archived || field(it, 'parentId', 'parent_id')) continue;
    const sellable = !isOptionOnlyItem(it) && !(opts && opts.hiddenOn && it.visibility && typeof it.visibility === 'object' && it.visibility[opts.hiddenOn] === false);
    const seen = new Set();
    for (const id of [it.cat, ...(Array.isArray(it.cats) ? it.cats : [])]) {
      if (id == null || seen.has(id)) continue;
      seen.add(id);
      bump(id, sellable);
    }
  }
  const kids = new Map();
  for (const c of cats) {
    const p = field(c, 'parentId', 'parent_id');
    if (p == null) continue;
    if (!kids.has(p)) kids.set(p, []);
    kids.get(p).push(c.id);
  }
  const totals = new Map();
  const sum = (id, trail) => {
    if (totals.has(id)) return totals.get(id);
    if (trail.has(id)) return { all: 0, sellable: 0 };   // a cyclic parent id adds nothing twice
    trail.add(id);
    const own = rows.get(id) || { all: 0, sellable: 0 };
    const t = { all: own.all, sellable: own.sellable };
    for (const k of (kids.get(id) || [])) {
      const s = sum(k, trail);
      t.all += s.all;
      t.sellable += s.sellable;
    }
    totals.set(id, t);
    return t;
  };
  const out = new Set();
  for (const c of cats) {
    const t = sum(c.id, new Set());
    if (t.all > 0 && t.sellable === 0) out.add(c.id);
  }
  return out;
}

/**
 * Rule 10. A rename carries the kitchen and receipt names that only mirrored the old name.
 *
 * 19 Nov 2026, Coffee Boy (Peter: "new items added to POS come up on KDS as new item"). "+ Item"
 * makes a product called "New item" and stamps that into its kitchen and receipt names; the
 * editor's name box then only changed menuName. So 447 products across 13 venues went to the
 * kitchen screen and onto customer receipts as "New item" while the till button said "Oreo
 * Sandwich Filled Donut". The columns always hold a value (both save paths default them to the
 * display name), so a populated kitchen name is not an override: it is one only when it differs
 * from the name it was saved beside.
 *   current  the item as it is now (store shape or raw row)
 *   patch    the edit about to be applied
 * Returns the fields to add to the edit: { kitchenName, receiptName } (either, both or none).
 * An edit that sets a kitchen or receipt name itself, one that does not change the display
 * name, and a kitchen or receipt name that was really typed (different from the old name and
 * not the "New item", "New size" or "New variant" placeholder) are left alone.
 */
const PLACEHOLDER_NAME = /^new (item|size|variant)( \d+)?$/i;   // 5.12.128: a new variant is "New variant"
const cleanName = (v) => (v == null ? '' : String(v).trim());
export function namesPatchForRename(current, patch) {
  if (!current || !patch || typeof patch !== 'object') return {};
  const given = (k) => k in patch && patch[k] !== undefined && patch[k] !== null;
  const next = cleanName(given('menuName') ? patch.menuName : given('menu_name') ? patch.menu_name : given('name') ? patch.name : '');
  const was = cleanName(current.menuName ?? current.menu_name ?? current.name);
  if (!next || next === was) return {};
  const mirrors = (v) => {
    const s = cleanName(v);
    return !s || s === was || s === cleanName(current.name) || PLACEHOLDER_NAME.test(s);
  };
  const out = {};
  if (!given('kitchenName') && !given('kitchen_name') && mirrors(current.kitchenName ?? current.kitchen_name)) out.kitchenName = next;
  if (!given('receiptName') && !given('receipt_name') && mirrors(current.receiptName ?? current.receipt_name)) out.receiptName = next;
  return out;
}

/**
 * 5.12.119: the option groups of a product (its own, its sizes', and the groups those open), with
 * the options that are linked to a sub item (only those can be 86'd: the 86 list holds menu rows).
 * Returns [{ id, name, options: [{ itemId, name }] }], a group once, in the order met.
 */
export function itemOptionGroups(item, menuItems, modifierGroupDefs) {
  const defs = new Map((modifierGroupDefs || []).filter(Boolean).map(d => [d.id, d]));
  const lookup = optionItemLookup(menuItems);
  const owners = [item, ...(menuItems || []).filter(r => r && !r.archived && (r.parentId || r.parent_id) === item?.id)].filter(Boolean);
  const queue = owners.flatMap(o => (o.assignedModifierGroups || o.assigned_modifier_groups || []).map(assignmentGroupId)).filter(Boolean);
  const seen = new Set();
  const out = [];
  while (queue.length) {
    const id = queue.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    const def = defs.get(id);
    if (!def) continue;
    const options = [];
    for (const o of (def.options || [])) {
      if (!o) continue;
      if (o.subGroupId) queue.push(o.subGroupId);
      // Linked by id, else the sub item of the same name (rule 11 resolveOptionItem, the lookup
      // every screen uses to grey an 86'd option), so what is 86'd here is what they read.
      const row = resolveOptionItem(o, lookup).item;
      if (!row || row.archived || options.some(x => x.itemId === row.id)) continue;
      options.push({ itemId: row.id, name: o.name || row.menuName || row.name || 'Option' });
    }
    if (options.length) out.push({ id: def.id, name: def.name || 'Options', options });
  }
  return out;
}

/**
 * The picture an OPTION shows on the kiosk and in online ordering (14 Dec 2026).
 *
 * Hot Chick & Twisted Burger added pictures to 14 option only items (Teriyaki, Croutons, Jalapenos
 * ...) and none showed: an option used to borrow a picture only from a sub item that is ALSO sold
 * alone. Peter: "yes change the rule". A picture someone uploaded to the item is meant to be seen.
 * Order: the option's own picture, the item it is linked to, a sold alone sub item of the same
 * name, any sub item of the same name. Descriptions keep the sold alone rule: this is pictures only.
 */
export function optionPicture(opt, { linked = null, soldAloneMatch = null, anyMatch = null } = {}) {
  const pick = (v) => (typeof v === 'string' && v.trim() ? v : null);
  return pick(opt?.image) || pick(linked?.image) || pick(soldAloneMatch?.image) || pick(anyMatch?.image) || null;
}

/**
 * The menu item an option is linked to, by its itemId (or item_id). Null when it has no link.
 *
 * 15 Dec 2026, Hot Chick & Twisted Burger: two sub items were both called "Hot Chick Miso Mayo",
 * each with its own picture. The Back Office option list and the POS option step found the
 * picture by NAME, so the option showed the other item's picture even though it was linked to the
 * right one. Renaming the other item "fixed" it, which made the link look wrong when it was not.
 * Every screen now finds the option's item by its link first, as the kiosk and online already do.
 */
export function optionLinkedItem(opt, items) {
  const linkId = opt?.itemId || opt?.item_id;
  if (!linkId || !Array.isArray(items)) return null;
  return items.find((r) => r && r.id === linkId) || null;
}

/**
 * Rule 11. THE ITEM BEHIND AN OPTION (15 Dec 2026). Every screen and server path that turns a
 * modifier option into a menu item asks this, so they all agree.
 *
 *   1. The item the option is LINKED to (itemId, or item_id on a raw row), when that row is in
 *      the list. A link always wins: a name is never used for an option that finds its item.
 *   2. Only when the option has no link, or its link finds no row in the list (a row deleted by
 *      hand, or a list that leaves some rows out): a sub item of the same name (rule 8). First a
 *      sub item whose POS button shows that name (a sold alone one first, else any), and only
 *      then one whose other name (kitchen, receipt, its name under a different button name)
 *      matches (a sold alone one first, else any).
 *
 * Why the button name first (15 Dec 2026 review): "Extra Cheese" with the kitchen name "Cheese"
 * sat next to a sub item called "Cheese". An option "Cheese" with no link took Extra Cheese's
 * stock, 86 and picture on the POS, because every name was checked at once and the first row
 * won. The POS used to match the button name only; now every screen does that first.
 *
 * WHY: Hot Chick & Twisted Burger had two sub items both called "Hot Chick Miso Mayo", each with
 * its own picture. An option linked to the second showed the first one's picture in Back Office
 * and on the POS, because those screens found the item by name. The same name lookup also chose
 * the allergens, the 86 and the stock count, so the wrong item's allergens could reach a guest.
 *
 * Returns { linkId, linked, soldAloneMatch, anyMatch, item, id }:
 *   linked          the linked row (null when the option has no link, or it finds no row)
 *   soldAloneMatch  the name match when it is sold alone, else null (only when nothing is linked)
 *   anyMatch        the sub item the name finds, as in step 2 (only when nothing is linked)
 *   item            the row to read pictures, allergens and descriptions from (linked, else anyMatch)
 *   id              the id to check 86 and stock against: the link (even when its row is not in
 *                   the list, as every screen has always done), else the name match's id
 * `itemsOrLookup` is the item list (store or raw rows) or optionItemLookup(list).
 */
const lookupCache = new WeakMap();
export function optionItemLookup(items) {
  const list = Array.isArray(items) ? items : [];
  // Built once per list (lists are replaced, never edited in place, when the menu changes).
  const hit = Array.isArray(items) ? lookupCache.get(items) : null;
  if (hit && hit.size === list.length) return hit.lookup;
  const byId = new Map();
  for (const r of list) if (r && r.id != null && !byId.has(r.id)) byId.set(r.id, r);
  const lookup = {
    byId,
    shownSoldAlone: subitemNameIndex(list, { soldAloneOnly: true, shownOnly: true }),
    shownAny: subitemNameIndex(list, { shownOnly: true }),
    soldAlone: subitemNameIndex(list, { soldAloneOnly: true }),
    any: subitemNameIndex(list),
  };
  if (Array.isArray(items)) lookupCache.set(items, { size: list.length, lookup });
  return lookup;
}

export function resolveOptionItem(opt, itemsOrLookup) {
  const lk = itemsOrLookup && itemsOrLookup.byId instanceof Map ? itemsOrLookup : optionItemLookup(itemsOrLookup);
  const linkId = (opt && (opt.itemId || opt.item_id)) || null;
  const linked = linkId != null ? (lk.byId.get(linkId) || null) : null;
  if (linked) return { linkId, linked, soldAloneMatch: null, anyMatch: null, item: linked, id: linked.id };
  const key = String((opt && (opt.name || opt.label)) || '').trim().toLowerCase();
  // The button name first (sold alone, then any), then the other names (sold alone, then any).
  const anyMatch = key
    ? (lk.shownSoldAlone.get(key) || lk.shownAny.get(key) || lk.soldAlone.get(key) || lk.any.get(key) || null)
    : null;
  // soldAloneMatch is the row the name found, when that row is sold alone (never a different row,
  // so another sub item's kitchen or receipt name never lends its picture or words).
  const soldAloneMatch = anyMatch && resolveSoldAlone(anyMatch) ? anyMatch : null;
  return { linkId, linked: null, soldAloneMatch, anyMatch, item: anyMatch, id: linkId || (anyMatch ? anyMatch.id : null) };
}

/**
 * An option's description for a guest (kiosk). Its own, else the item behind it when that item is
 * a sub item that is also sold alone (the sold alone rule: an option only sub item is not written
 * for customers). A linked item that is not sold alone gives none: the name is never used then,
 * so another item of the same name can never lend its words.
 *   resolved  resolveOptionItem(opt, items)
 */
export function optionDescription(opt, resolved) {
  if (opt?.description) return opt.description;
  const r = resolved || {};
  if (r.linked) {
    const row = r.linked;
    return row.type === 'subitem' && resolveSoldAlone(row) && row.description ? row.description : null;
  }
  return r.soldAloneMatch?.description || null;
}


/**
 * Rule 12. ONE NAME, ONE ITEM AT A SITE (15 Dec 2026).
 *
 * No two live items at one site share a name: products AND sub items share one name space.
 * Left out: sizes (a parent id: Small and Large repeat under different products), spacers and
 * archived items. Names are compared on the name the POS button shows (menu name, else name),
 * trimmed, in any case. This widens the v5.5.797 product rule (store findDuplicateProductName),
 * which left sub items out, so two sub items (or a sub item and a product) could share a name.
 *
 * WHY: Hot Chick & Twisted Burger had two sub items both called "Hot Chick Miso Mayo". An option
 * linked to one showed the other one's picture (fixed by rule 11), and nobody could tell the two
 * apart in Back Office. Items that already share a name are never changed by the code: Back
 * Office lists them (duplicateNameGroups) so the venue renames one.
 * Reads the store shape and raw rows.
 */
export const itemDisplayName = (row) => String(row?.menuName || row?.menu_name || row?.name || '');
const nameKey = (v) => String(v == null ? '' : v).trim().toLowerCase();

/** True when the item takes part in the name rule: live, not a size, not a spacer. */
export function inNameRule(row) {
  if (!row || row.archived === true) return false;
  if (field(row, 'parentId', 'parent_id')) return false;
  return (row.type || 'simple') !== 'spacer';
}

/** The live item (in the rule) that already has this name, or null. excludeId: the item itself. */
export function findNameClash(items, name, { excludeId = null } = {}) {
  const key = nameKey(name);
  if (!key) return null;
  for (const row of (Array.isArray(items) ? items : [])) {
    if (!row || (excludeId != null && row.id === excludeId) || !inNameRule(row)) continue;
    if (nameKey(itemDisplayName(row)) === key) return row;
  }
  return null;
}

/**
 * The name an edit must be checked for, or null when the rule has nothing to say. Only when the
 * item ends up in the rule AND its name changes, or it was not in the rule before (a size made a
 * product, a spacer made an item, an archived item brought back). An item that already shares its
 * name stays editable (price, picture, type between product and sub item) until someone renames it.
 *   current  the item as it is now; patch  the edit about to be applied
 */
export function nameToCheckForEdit(current, patch) {
  if (!current || !patch || typeof patch !== 'object') return null;
  const has = (k) => Object.prototype.hasOwnProperty.call(patch, k) && patch[k] !== undefined;
  const menu = has('menuName') ? patch.menuName : has('menu_name') ? patch.menu_name : (current.menuName ?? current.menu_name);
  const next = menu || (has('name') ? patch.name : current.name) || '';
  const after = {
    type: has('type') ? patch.type : current.type,
    parentId: has('parentId') ? patch.parentId : has('parent_id') ? patch.parent_id : field(current, 'parentId', 'parent_id'),
    archived: has('archived') ? patch.archived : current.archived,
  };
  if (!inNameRule(after) || !nameKey(next)) return null;
  if (!inNameRule(current) || nameKey(next) !== nameKey(itemDisplayName(current))) return String(next).trim();
  return null;
}

/**
 * Plain words for a name that is taken at this site. When the item that has it is a sub item that
 * is only an option (hidden from the POS, kiosk and online), the venue usually wants THAT item on
 * sale, so the words name the Sold alone switch first and a new name second (15 Dec 2026 review:
 * "choose a different one" alone sent them to make "Fries 2" beside the Fries they already had).
 */
export function nameTakenWords(name, clash) {
  const shown = itemDisplayName(clash).trim() || String(name || '').trim();
  if (clash && isOptionOnlyItem(clash)) {
    return `"${shown}" is already a sub item at this site, used only as an option. Two items cannot share a name. To sell it on its own, open it and switch Sold alone on. Or choose a different name.`;
  }
  const kind = clash?.type === 'subitem' ? 'sub item' : 'product';
  return `"${shown}" is already the name of a ${kind} at this site. Two items cannot share a name, so choose a different one.`;
}

/**
 * Plain words for Unarchive when a live item already has the archived item's name. Nothing is
 * being named on that screen, so these say what stays as it is and what to do next.
 */
export function unarchiveNameWords(name, clash) {
  const shown = itemDisplayName(clash).trim() || String(name || '').trim();
  const kind = clash?.type === 'subitem' ? 'sub item' : 'product';
  return `"${shown}" is already the name of a live ${kind} at this site, so this one stays archived. Two items cannot share a name. Rename one of them, then unarchive it.`;
}

const countWords = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
const nameList = (list) => (list.length > 5 ? `${list.slice(0, 5).join(', ')} and ${list.length - 5} more` : list.join(', '));

/** The importer's words for items it did not make because the name is already on the menu here. */
export function importKeptWords(names) {
  const list = (Array.isArray(names) ? names : []).filter(Boolean);
  if (!list.length) return '';
  const one = list.length === 1;
  return `${countWords(list.length, 'item was', 'items were')} already on the menu, so ${one ? 'the one already there was' : 'the ones already there were'} kept and not added again: ${nameList(list)}.`;
}

/**
 * The names more than one live item at this site has (rule 12), for Back Office's notice. Only
 * reads: nothing is ever changed for the venue. Each group: { name, items: [{ id, name, kind }] }
 * where kind is 'product' or 'sub item'. Groups in name order, items in menu order.
 */
export function duplicateNameGroups(items) {
  const byKey = new Map();
  for (const row of (Array.isArray(items) ? items : [])) {
    if (!inNameRule(row)) continue;
    const shown = itemDisplayName(row).trim();
    const key = nameKey(shown);
    if (!key) continue;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push({ id: row.id, name: shown, kind: row.type === 'subitem' ? 'sub item' : 'product' });
  }
  return [...byKey.values()].filter((g) => g.length > 1)
    .map((g) => ({ name: g[0].name, items: g }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The notice's opening words ('' when no name is shared). */
// 19 Dec 2026: the one line the notice shows while it is closed. Peter: the full notice took
// half the screen and the menu could not be worked on.
export function duplicateNameShortWords(groups) {
  const n = Array.isArray(groups) ? groups.length : 0;
  if (!n) return '';
  return `${n === 1 ? '1 name is' : `${n} names are`} used by more than one item here. Rename one of each.`;
}

export function duplicateNameWords(groups) {
  const n = Array.isArray(groups) ? groups.length : 0;
  if (!n) return '';
  return `${n === 1 ? '1 name is' : `${n} names are`} used by more than one item at this site. Two items with one name get mixed up (an option can show the other one's picture). Open them and rename one. Nothing changes until you do.`;
}

/**
 * Rule 12 for a Shared or Global copy written at ANOTHER site (15 Dec 2026 review). The old
 * sharing engine (lib/db.js setMenuItemScope, its modifier group copy, propagateScopedEdit, and
 * pullSharedProductsTo when a site is added) writes rows straight to the other site's menu. It
 * never looked at the names there, so sharing Latte to Leeds, which had its own Latte, made a
 * second Latte at Leeds, and a rename at the owning site put a taken name on Leeds' copy.
 *
 *   peerRows   the other site's items (live ones are enough; archived are left out anyway)
 *   name       the name the copy will show there (menu name, else name)
 *   type       the copy's type (a spacer is left out of the rule)
 *   ownIds     ids that are this product's own copy there (never a clash with itself)
 *   masterId   this product's master id (any row there that is a copy of it is its own)
 *   existing   the copy row there now, or null when none yet: { name, menu_name, archived }
 *   restoring  true when this write brings an archived copy back (a re-send, or Global unarchive)
 * Returns null when the write may go ahead as it is, else { clash, action }:
 *   'skip'          no copy there yet: none is made
 *   'keepName'      a live copy would be renamed onto a taken name: it keeps the name it has
 *   'keepArchived'  an archived copy would come back beside a live item of that name: it stays archived
 * A copy that already shares its name there is left as it is (the code never changes what the
 * venue has; Back Office lists the pair).
 */
export function shareCopyNameCheck(peerRows, { name, type = 'simple', ownIds = [], masterId = null, existing = null, restoring = false } = {}) {
  if (!inNameRule({ type, archived: false })) return null;
  const own = new Set((Array.isArray(ownIds) ? ownIds : []).filter(Boolean));
  const others = (Array.isArray(peerRows) ? peerRows : []).filter((r) => r && !own.has(r.id)
    && !(masterId && field(r, 'masterId', 'master_id') === masterId));
  const clash = findNameClash(others, name);
  if (!clash) return null;
  if (!existing) return { clash, action: 'skip' };
  if (existing.archived === true) return restoring ? { clash, action: 'keepArchived' } : null;
  if (nameKey(itemDisplayName(existing)) !== nameKey(name)) return { clash, action: 'keepName' };
  return null;
}

/**
 * Plain words for shareCopyNameCheck. venue: the other site's name. subItemLinked: a sub item copy
 * that was not made (skip) or stays archived (keepArchived), whose option there now uses the
 * site's own item of that name.
 */
export function shareNameWords({ venue, name, check, existing = null, subItemLinked = false }) {
  const at = String(venue || 'the other site').trim();
  const shown = String(name || '').trim();
  const other = itemDisplayName(check?.clash).trim() || shown;
  const kind = check?.clash?.type === 'subitem' ? 'sub item' : 'product';
  const rule = 'Two items at one site cannot share a name.';
  if (check?.action === 'skip') {
    return subItemLinked
      ? `"${shown}" was not copied to ${at} as a new sub item: ${at} already has its own ${kind} called "${other}", so the option there uses that one. ${rule} To keep them apart, rename one of them, then share again.`
      : `"${shown}" was not copied to ${at}: ${at} already has its own ${kind} called "${other}". ${rule} Rename one of them, then share again.`;
  }
  if (check?.action === 'keepName') {
    const was = itemDisplayName(existing).trim();
    return `The copy at ${at} kept its name${was ? ` "${was}"` : ''}: ${at} already has its own ${kind} called "${other}". ${rule} Rename one of them, then save again.`;
  }
  if (check?.action === 'keepArchived') {
    return `The copy of "${shown}" at ${at} stays archived: ${at} already has a live ${kind} called "${other}"${subItemLinked ? ', so the option there uses that one' : ''}. ${rule} Rename one of them, then share again.`;
  }
  return '';
}

/** One toast's worth of shareNameWords: the first two, then how many more ('' when none). */
export function shareNameTakenSummary(list) {
  const words = [...new Set((Array.isArray(list) ? list : []).filter(Boolean))];
  if (!words.length) return '';
  const more = words.length - 2;
  return words.slice(0, 2).join(' ') + (more > 0 ? ` ${more} more ${more === 1 ? 'copy was' : 'copies were'} held back the same way.` : '');
}
