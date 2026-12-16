// src/lib/msm/msmLock.js
//
// MULTI SITE MENU, ROUND 2 (17 Oct 2026, v5.11.75, design 3.2 and the design review): the Menu
// Manager lock. Pure, tested (msmLock.test.js).
//
// A product or an option group that the Multi site menu manages at a site has fields head office owns:
// a change made to them at the site is replaced by the next publish, so the site's screens show
// them read only and the store refuses to save them (every screen goes through the store: Menu
// Manager, the menu visualiser, the canvas menu, the AI tools and the bulk VAT tool). A field the
// site KEEPS as its own (msm_product_sites.kept, msm_modifier_group_sites.kept) stays editable.
//
// Still the site's own, always: button colour, order, print centre, timed menu prices
// (pricing.menus), 86, cooking preferences (instruction groups), recipes, the sharing scope.
//
// It stays a SCREEN lock, not a database lock (design 8): publish is the guard. When the managed
// lists cannot be read, nothing is locked and the site works as it does today.

// 5.12.57 (US basics, batch 6): the lock note names the venue's own tax (VAT at a UK venue, as before).
import { activeTaxText as tt } from '../taxWords.js';
import { activeText } from '../venueWords.js';   // 5.12.314: UK and US words

const has = (o, k) => !!o && typeof o === 'object' && Object.prototype.hasOwnProperty.call(o, k);
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

// Store patch keys (camel and snake spellings) -> the venue column the Multi site menu owns.
export const OWNED_ITEM_KEYS = Object.freeze({
  name: 'name', menuName: 'menu_name', menu_name: 'menu_name',
  receiptName: 'receipt_name', receipt_name: 'receipt_name',
  kitchenName: 'kitchen_name', kitchen_name: 'kitchen_name',
  description: 'description', cat: 'cat', cats: 'cats',
  taxRateId: 'tax_rate_id', tax_rate_id: 'tax_rate_id',
  taxProfileId: 'tax_rate_id', tax_profile_id: 'tax_rate_id',
  taxOverrides: 'tax_overrides', tax_overrides: 'tax_overrides',
  allergens: 'allergens', tags: 'tags', image: 'image',
  assignedModifierGroups: 'assigned_modifier_groups', assigned_modifier_groups: 'assigned_modifier_groups', modifierGroups: 'assigned_modifier_groups',
  // visibility (where it shows) is NOT here: publish never writes it on an existing row, so it
  // stays the site's (17 Oct verification; Peter's UI issue 2).
  soldAlone: 'sold_alone', sold_alone: 'sold_alone', type: 'type',
  itemCode: 'item_code', item_code: 'item_code', parentId: 'parent_id', parent_id: 'parent_id',
  price: 'pricing',
  // 5.12.124: a Combo's steps (menu_items.combo). Head office sets them in the Multi site menu; a site
  // that keeps its own steps (kept 'combo') edits them here.
  combo: 'combo',
});

// The prices head office owns inside pricing (the Standard price and the order type prices publish
// writes). Delivery stays editable at the site (5.12.120): the Multi site menu writes a delivery price
// only where it holds one (msmPlan writesChannel), and a site that has its own keeps it. A site
// that changes one the group set shows as drift, as any edit made around the lock does.
// pricing.menus (timed menu prices) and anything else stay the site's (17 Oct verification).
export const OWNED_PRICE_KEYS = Object.freeze(['base', 'dineIn', 'takeaway', 'collection', 'driveThru']);
// The VAT by order type keys head office owns (msmModel ORDER_TYPE_TAX_KEYS). A site's counter,
// drive thru and collection keys are copied as they are by publish, so they stay editable here.
export const OWNED_TAX_KEYS = Object.freeze(['dine-in', 'takeaway', 'delivery', 'bar']);

// An option group's fields head office owns (store spelling -> column for the kept check).
export const OWNED_GROUP_KEYS = Object.freeze({
  name: 'name', min: 'min', max: 'max', minSelect: 'min', maxSelect: 'max', min_select: 'min', max_select: 'max',
  selectionType: 'selection_type', selection_type: 'selection_type',
});
// The keys of one option head office owns. Any other key on an option (an 86 flag, a colour) stays
// the site's.
export const OWNED_OPTION_KEYS = Object.freeze(['name', 'price', 'itemId', 'item_id', 'subGroupId', 'sub_group_id']);

// Plain words for each owned column (shown in the lock note).
const WORDS = {
  name: 'name', menu_name: 'name', receipt_name: 'receipt name', kitchen_name: 'kitchen name', description: 'description',
  cat: 'category', cats: 'extra categories', tax_rate_id: 'VAT', tax_overrides: 'VAT by order type', allergens: 'allergens',   // taxText: lockWord
  tags: 'dietary tags', image: 'photo', assigned_modifier_groups: 'option groups', visibility: 'channels it shows on',
  sold_alone: 'sold on its own setting', type: 'type', item_code: 'item code', parent_id: 'variant link', pricing: 'prices',
  min: 'rules', max: 'rules', selection_type: 'kind of choice', options: 'options',
  sold_as: 'order types it is sold on',
  combo: 'steps',
  shown_on: 'places head office hides it',
};
export const lockWord = (col) => tt(WORDS[col] || 'this setting', { mid: true });

/** The words every lock note uses. */
export const LOCK_WORDS = Object.freeze({
  product: 'Head office sets this in the Multi site menu. Ask the people who run your Multi site menu to change it there.',
  group: 'This option group is managed by head office in the Multi site menu. Its name, rules, options and prices are set there.',
  get stillYours() { return activeText('Still yours here: button [[colour]], order, print [[centre]], timed menu prices, 86, cooking preferences and recipes.'); },
});

// "no_price" (17 Oct recheck: the site's row has no Standard price) is not a setting the site keeps
// and edits here: prices stay head office's, so it is never listed or unlocked.
const keptSet = (kept) => new Set((Array.isArray(kept) ? kept : kept instanceof Set ? [...kept] : []).filter((k) => k !== 'no_price'));

/**
 * The part of a store patch a site may save on a product the Multi site menu manages.
 *   patch   the store patch (camel or snake keys)
 *   cur     the product as the store holds it now (for the prices)
 *   kept    the columns this site keeps as its own (msm_managed_items kept)
 * Returns { patch, dropped: [columns] }. A patch with nothing owned comes back as it was.
 */
export function lockedItemPatch(patch, cur, kept = []) {
  const k = keptSet(kept);
  const out = {};
  const dropped = new Set();
  for (const [key, value] of Object.entries(patch || {})) {
    // VAT by order type, key by key: only the four keys head office owns are kept as they were.
    if ((key === 'taxOverrides' || key === 'tax_overrides') && !k.has('tax_overrides')) {
      const was = cur && cur[key] && typeof cur[key] === 'object' ? cur[key] : (cur && cur.taxOverrides && typeof cur.taxOverrides === 'object' ? cur.taxOverrides : {});
      const next = value && typeof value === 'object' ? { ...value } : {};
      let changed = false;
      for (const tk of OWNED_TAX_KEYS) {
        if (!same(next[tk], was[tk])) { changed = true; if (has(was, tk)) next[tk] = was[tk]; else delete next[tk]; }
      }
      if (changed) dropped.add('tax_overrides');
      if (!same(next, was)) out[key] = next;
      continue;
    }
    if (key === 'pricing') {
      const was = cur?.pricing && typeof cur.pricing === 'object' ? cur.pricing : {};
      const next = value && typeof value === 'object' ? { ...value } : {};
      let changed = false;
      for (const pk of OWNED_PRICE_KEYS) {
        if (!same(next[pk], was[pk])) { changed = true; if (has(was, pk)) next[pk] = was[pk]; else delete next[pk]; }
      }
      if (changed) dropped.add('pricing');
      if (!same(next, was)) out.pricing = next;
      continue;
    }
    // 5.12.115 "Sold as" (lib/soldAs.js): where a product shows stays the site's, but the order
    // types it is sold on (visibility.notSoldAs) are head office's. A site's save keeps its own
    // switches and the list goes back to what it was.
    if (key === 'visibility') {
      const was = cur && cur.visibility && typeof cur.visibility === 'object' ? cur.visibility : {};
      const next = value && typeof value === 'object' ? { ...value } : value;
      if (next && typeof next === 'object' && !same(next.notSoldAs ?? null, was.notSoldAs ?? null)) {
        if (has(was, 'notSoldAs')) next.notSoldAs = was.notSoldAs; else delete next.notSoldAs;
        dropped.add('sold_as');
      }
      // 5.12.116 "Shows on": the switches head office hid stay off, and its list stays as it was.
      if (next && typeof next === 'object') {
        const hidden = Array.isArray(was.notShownOn) ? was.notShownOn : [];
        let touched = !same(next.notShownOn ?? null, was.notShownOn ?? null);
        if (has(was, 'notShownOn')) next.notShownOn = was.notShownOn; else delete next.notShownOn;
        for (const k of hidden) if (next[k] !== false) { next[k] = false; touched = true; }
        if (touched) dropped.add('shown_on');
      }
      if (!cur || !same(next, cur.visibility)) out[key] = next;
      continue;
    }
    const col = OWNED_ITEM_KEYS[key];
    if (!col || k.has(col)) { out[key] = value; continue; }
    // The same value as now is harmless (a screen that sends the whole row): let it through.
    const now = cur ? (has(cur, key) ? cur[key] : undefined) : undefined;
    if (cur && same(now, value)) { out[key] = value; continue; }
    dropped.add(col);
  }
  return { patch: out, dropped: [...dropped] };
}

/**
 * The part of a store patch a site may save on an option group the Multi site menu manages.
 *   patch      { name, min, max, selectionType, options, ... }
 *   cur        the group as the store holds it now
 *   kept       the group columns this site keeps (msm_managed_groups kept)
 *   ownedIds   the venue option ids the Multi site menu owns in this group (Set or array)
 * Options: head office's options keep their name, price, sub item and Then ask, and are never taken
 * out; options the site added itself, and any other key, stay the site's.
 * Returns { patch, dropped: [columns] }.
 */
export function lockedGroupPatch(patch, cur, kept = [], ownedIds = []) {
  const k = keptSet(kept);
  const owned = new Set(ownedIds instanceof Set ? [...ownedIds] : Array.isArray(ownedIds) ? ownedIds : []);
  const out = {};
  const dropped = new Set();
  for (const [key, value] of Object.entries(patch || {})) {
    if (key === 'options') {
      const was = Array.isArray(cur?.options) ? cur.options : [];
      const next = Array.isArray(value) ? value.map((o) => (o && typeof o === 'object' ? { ...o } : o)) : [];
      const wasById = new Map(was.filter((o) => o && owned.has(o.id)).map((o) => [o.id, o]));
      for (const o of next) {
        const w = o && wasById.get(o.id);
        if (!w) continue;
        for (const ok of OWNED_OPTION_KEYS) {
          if (!same(o[ok], w[ok])) { dropped.add('options'); if (has(w, ok)) o[ok] = w[ok]; else delete o[ok]; }
        }
      }
      // An option head office owns that the patch took out goes back where it was.
      for (const [id, w] of wasById) {
        if (next.some((o) => o && o.id === id)) continue;
        dropped.add('options');
        const at = was.indexOf(w);
        next.splice(Math.min(at, next.length), 0, { ...w });
      }
      if (!same(next, was)) out.options = next;
      continue;
    }
    const col = OWNED_GROUP_KEYS[key];
    if (!col || k.has(col)) { out[key] = value; continue; }
    if (cur && same(cur[key], value)) { out[key] = value; continue; }
    dropped.add(col);
  }
  return { patch: out, dropped: [...dropped] };
}

/** One option's patch (store updateModifierGroupOption) on a managed group. */
export function lockedOptionPatch(patch, ownedOption) {
  if (!ownedOption) return { patch: { ...(patch || {}) }, dropped: [] };
  const out = {};
  let dropped = false;
  for (const [key, value] of Object.entries(patch || {})) {
    if (OWNED_OPTION_KEYS.includes(key) && !same(ownedOption[key], value)) { dropped = true; continue; }
    out[key] = value;
  }
  return { patch: out, dropped: dropped ? ['options'] : [] };
}

/**
 * The toast after a refused edit: "Latte: head office sets the prices and the name in the Multi site
 * menu, so this was not changed here." The verb never depends on the word (17 Oct verification:
 * "the prices is set").
 */
export function droppedWords(name, dropped) {
  const words = [...new Set((dropped || []).map(lockWord))];
  if (!words.length) return '';
  const list = words.length === 1 ? words[0] : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
  return `${name || 'This product'}: head office sets the ${list} in the Multi site menu, so this was not changed here.`;
}

/**
 * What the lock means for one product at this site, for the screens.
 *   state   msmManaged.msmManagedState()
 * Returns null when the product is not managed, else { kept: Set(columns), locked(col) }.
 */
export function itemLock(state, id) {
  if (!state || !id || !state.ids || !state.ids.has(id)) return null;
  const kept = keptSet(state.kept && state.kept.get ? state.kept.get(id) : []);
  return { kept, locked: (col) => !kept.has(col) };
}
/** The same for an option group: { kept, ownedOptions: Set, locked(col) } or null. */
export function groupLock(state, id) {
  if (!state || !id || !state.groups || !state.groups.has(id)) return null;
  const kept = keptSet(state.groupKept && state.groupKept.get ? state.groupKept.get(id) : []);
  const ownedOptions = (state.groupOptions && state.groupOptions.get && state.groupOptions.get(id)) || new Set();
  return { kept, ownedOptions, locked: (col) => !kept.has(col) };
}
