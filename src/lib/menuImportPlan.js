/**
 * menuImportPlan.js: what the AI menu importer (Back Office, Menu, Import) makes and what it
 * leaves alone, under rule 12 (one name, one item at a site; lib/menuRules.js). Pure, so
 * node:test can load it. MenuImportModal runs the plan with the store's addMenuItem.
 *
 * WHY (15 Dec 2026 review): the importer made items in the order the menu lists them and skipped
 * any name already taken. A menu that offers "Choose your side: Fries" under Burgers before it
 * sells "Fries 3.50" under Sides made Fries an option only sub item first, then dropped the
 * product. Fries was not on sale on the POS, kiosk or online, and the words said it was already
 * on the menu.
 *
 * The plan:
 *   1. Products first (kind 'product', and every row with sizes), then options (kind 'option').
 *   2. A name that is both a product and an option in the file is made ONCE: a sub item that is
 *      sold alone, in the product's category at the product's price. It is on sale AND it can go
 *      in a modifier group (the Modifier groups tab only offers sub items). When the file gives
 *      the option its own price (a free side that is 3.50 on its own), the words say both prices,
 *      because adding a sub item to a group starts the option at the sub item's price.
 *   3. A name already on this site's menu is never made again. The item already there is left as
 *      it is (the code never changes what the venue has), and the words say what to do:
 *        kept          already on the menu (for an option row: any sub item, which can be that option)
 *        optionOnly    a product row whose name is a sub item that is only an option there. It is
 *                      not on sale, so the words say how to sell it (Also sell standalone).
 *        sizesOnOption the same, for a product row WITH SIZES: the sizes cannot go on a sub item,
 *                      so the words say they were not added and to rename the sub item first
 *        notOption     an option row whose name is a plain product. No option is made, and the
 *                      words say how (Sub item, Sold alone).
 *        sizedNotOption an option row whose name is a product with sizes or a combo (here or in
 *                      the file). Neither can be a sub item, so the words say to give the option
 *                      its own name. Never "tap Sub item" (it would hide the sizes or the steps).
 *        twice         two PRODUCT rows of one name in the file: made once. The same option
 *                      offered in several groups is normal and is made once without a word.
 *        merged        step 2; optionPrices: { name, price, optionPrice } where the two differ
 *
 *   items     the draft rows: { id, name, kind, variants?, categoryId, price, description, allergens }
 *   existing  the site's menu items now (store shape or raw rows)
 * Returns { steps, kept, optionOnly, sizesOnOption, notOption, sizedNotOption, twice, merged, optionPrices }:
 *   steps  in the order to make them: { make: 'variants' | 'product' | 'option' | 'both', row, optionRow? }
 *          ('both': row is the product row, optionRow the option row of the same name)
 *   the name lists hold each name once, in file order.
 */
import { findNameClash, isOptionOnlyItem, importKeptWords } from './menuRules.js';

const nameKey = (v) => String(v == null ? '' : v).trim().toLowerCase();
const hasSizes = (it) => Array.isArray(it?.variants) && it.variants.length > 0;
// The importer's own reading of a row: a row with sizes is a product whatever its kind says.
const isOptionRow = (it) => !hasSizes(it) && it?.kind === 'option';
const priceOf = (v) => Math.round((Number(v) || 0) * 100) / 100;
const hasPrice = (it) => it?.price != null && it.price !== '' && Number.isFinite(Number(it.price));
const parentOf = (row) => row?.parentId ?? row?.parent_id ?? null;

/** True when an item already on the menu cannot be made an option: it has sizes, or it is a combo. */
function cannotBeOption(item, existing) {
  if (!item) return false;
  if (item.type === 'variants' || item.type === 'combo') return true;
  return (Array.isArray(existing) ? existing : []).some((r) => r && r.archived !== true && parentOf(r) === item.id);
}

export function planImportItems(items, existing) {
  const rows = (Array.isArray(items) ? items : []).filter(Boolean);
  const plan = { steps: [], kept: [], optionOnly: [], sizesOnOption: [], notOption: [], sizedNotOption: [], twice: [], merged: [], optionPrices: [] };
  const add = (list, name) => { const n = String(name == null ? '' : name).trim(); if (n && !list.includes(n)) list.push(n); };
  const planned = new Map(); // name -> step
  const take = (it, make) => {
    const step = { make, row: it };
    const k = nameKey(it.name);
    if (k) planned.set(k, step);
    plan.steps.push(step);
  };

  for (const it of rows.filter((r) => !isOptionRow(r))) {
    const k = nameKey(it.name);
    if (!k) { take(it, hasSizes(it) ? 'variants' : 'product'); continue; }
    const here = findNameClash(existing, it.name);
    if (here) {
      if (!isOptionOnlyItem(here)) add(plan.kept, it.name);
      else add(hasSizes(it) ? plan.sizesOnOption : plan.optionOnly, it.name);
      continue;
    }
    // Named once, as it was made (a third row of that name, in any case, adds nothing).
    if (planned.has(k)) { add(plan.twice, planned.get(k).row.name); continue; }
    take(it, hasSizes(it) ? 'variants' : 'product');
  }

  for (const it of rows.filter(isOptionRow)) {
    const k = nameKey(it.name);
    if (!k) { take(it, 'option'); continue; }
    const here = findNameClash(existing, it.name);
    if (here) {
      // Any sub item already there can be put in a modifier group as this option.
      if (here.type === 'subitem') add(plan.kept, it.name);
      else add(cannotBeOption(here, existing) ? plan.sizedNotOption : plan.notOption, it.name);
      continue;
    }
    const made = planned.get(k);
    if (made) {
      if (made.make === 'product') {
        made.make = 'both'; made.optionRow = it; add(plan.merged, it.name);
        // An option row with no price of its own has nothing to keep.
        const price = priceOf(made.row.price), optionPrice = priceOf(it.price);
        if (hasPrice(it) && price !== optionPrice) plan.optionPrices.push({ name: String(made.row.name).trim(), price, optionPrice });
      } else if (made.make === 'variants') add(plan.sizedNotOption, it.name);
      // 'option' or 'both': the same option offered in another group. Made once, nothing to say.
      continue;
    }
    take(it, 'option');
  }
  return plan;
}

const countWords = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
const nameList = (list) => (list.length > 5 ? `${list.slice(0, 5).join(', ')} and ${list.length - 5} more` : list.join(', '));

/**
 * The importer's words for everything the plan did not make as the file said ('' when none).
 *   money  how a price is shown (the modal passes lib/currency money, so "£3.50" or "$3.50")
 */
export function importNameWords(plan, { money = (v) => (Number(v) || 0).toFixed(2) } = {}) {
  const p = plan || {};
  const out = [];
  const merged = (p.merged || []).filter(Boolean);
  if (merged.length) {
    const one = merged.length === 1;
    out.push(`${countWords(merged.length, 'item is on sale and also an option', 'items are on sale and also options')} in this menu, so ${one ? 'it was' : 'each was'} added once, as a sub item that is sold alone: ${nameList(merged)}.`);
  }
  // 15 Dec 2026 review: the merged sub item has the price it is sold at, and adding it to a
  // modifier group starts the option at that price. A free side would be charged at 3.50.
  const prices = (p.optionPrices || []).filter((x) => x && x.name);
  if (prices.length) {
    const one = prices.length === 1;
    const each = prices.slice(0, 5).map((x) => `${x.name} is ${money(x.price)} on its own and ${money(x.optionPrice)} as an option`).join('; ');
    const more = prices.length > 5 ? `; and ${prices.length - 5} more` : '';
    out.push(`The menu gives ${one ? 'it' : `${prices.length} of them`} a different price as an option: ${each}${more}. When you put ${one ? 'it' : 'them'} in a modifier group, change the option price to ${one ? money(prices[0].optionPrice) : 'the one the menu gives it as an option'}.`);
  }
  const twice = (p.twice || []).filter(Boolean);
  if (twice.length) {
    const one = twice.length === 1;
    out.push(`${countWords(twice.length, 'product was', 'products were')} listed more than once in the menu, so ${one ? 'it was' : 'each was'} added once: ${nameList(twice)}.`);
  }
  const kept = importKeptWords(p.kept);
  if (kept) out.push(kept);
  const optionOnly = (p.optionOnly || []).filter(Boolean);
  if (optionOnly.length) {
    const one = optionOnly.length === 1;
    out.push(`${countWords(optionOnly.length, 'item is already a sub item here, used only as an option', 'items are already sub items here, used only as options')}, so ${one ? 'it is' : 'they are'} not on sale and ${one ? 'was' : 'were'} not added again: ${nameList(optionOnly)}. To sell ${one ? 'it' : 'one'}, open it on the Items tab, switch on Also sell standalone and check its price.`);
  }
  const sizesOnOption = (p.sizesOnOption || []).filter(Boolean);
  if (sizesOnOption.length) {
    const one = sizesOnOption.length === 1;
    out.push(`${countWords(sizesOnOption.length, 'product has', 'products have')} sizes in this menu, but ${one ? 'its name is' : 'their names are'} already a sub item here, used only as an option. A sub item cannot have sizes, so ${one ? 'it and its sizes were' : 'they and their sizes were'} not added: ${nameList(sizesOnOption)}. To sell ${one ? 'it' : 'one'} in sizes, rename the sub item on the Items tab first, then add the product with its sizes.`);
  }
  const notOption = (p.notOption || []).filter(Boolean);
  if (notOption.length) {
    const one = notOption.length === 1;
    out.push(`${countWords(notOption.length, 'option was', 'options were')} not made, because ${one ? 'a product already has its name' : 'products already have their names'}: ${nameList(notOption)}. To use ${one ? 'that product' : 'one of them'} as an option too, open it, tap Sub item and switch Sold alone on.`);
  }
  const sizedNotOption = (p.sizedNotOption || []).filter(Boolean);
  if (sizedNotOption.length) {
    const one = sizedNotOption.length === 1;
    out.push(`${countWords(sizedNotOption.length, 'option was', 'options were')} not made, because ${one ? 'a product with sizes or a combo already has its name' : 'products with sizes or combos already have their names'}: ${nameList(sizedNotOption)}. ${one ? 'That product' : 'Those products'} cannot also be an option. To offer ${one ? 'it' : 'one'} as an option, add a sub item with a different name on the Items tab, then put it in a modifier group.`);
  }
  return out.join(' ');
}

/** True when the words ask the venue to do something (not only say what was merged). */
export function importNeedsAction(plan) {
  const p = plan || {};
  return ['kept', 'optionOnly', 'sizesOnOption', 'notOption', 'sizedNotOption', 'optionPrices'].some((k) => (p[k] || []).length > 0);
}
