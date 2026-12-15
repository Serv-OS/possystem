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
 *      in a modifier group (the Modifier groups tab only offers sub items).
 *   3. A name already on this site's menu is never made again. The item already there is left as
 *      it is (the code never changes what the venue has), and the words say what to do:
 *        kept        already on the menu (for an option row: any sub item, which can be that option)
 *        optionOnly  a product row whose name is a sub item that is only an option there. It is not
 *                    on sale, so the words say how to sell it (Also sell standalone).
 *        notOption   an option row whose name is a product that is not a sub item (or a product
 *                    with sizes in the file). No option is made, and the words say how.
 *        twice       the same name twice in the file: made once
 *        merged      step 2
 *
 *   items     the draft rows: { id, name, kind, variants?, categoryId, price, description, allergens }
 *   existing  the site's menu items now (store shape or raw rows)
 * Returns { steps, kept, optionOnly, notOption, twice, merged }:
 *   steps  in the order to make them: { make: 'variants' | 'product' | 'option' | 'both', row, optionRow? }
 *          ('both': row is the product row, optionRow the option row of the same name)
 *   the rest are lists of names, each name once, in file order.
 */
import { findNameClash, isOptionOnlyItem, importKeptWords } from './menuRules.js';

const nameKey = (v) => String(v == null ? '' : v).trim().toLowerCase();
const hasSizes = (it) => Array.isArray(it?.variants) && it.variants.length > 0;
// The importer's own reading of a row: a row with sizes is a product whatever its kind says.
const isOptionRow = (it) => !hasSizes(it) && it?.kind === 'option';

export function planImportItems(items, existing) {
  const rows = (Array.isArray(items) ? items : []).filter(Boolean);
  const plan = { steps: [], kept: [], optionOnly: [], notOption: [], twice: [], merged: [] };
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
    if (here) { add(isOptionOnlyItem(here) ? plan.optionOnly : plan.kept, it.name); continue; }
    if (planned.has(k)) { add(plan.twice, it.name); continue; }
    take(it, hasSizes(it) ? 'variants' : 'product');
  }

  for (const it of rows.filter(isOptionRow)) {
    const k = nameKey(it.name);
    if (!k) { take(it, 'option'); continue; }
    const here = findNameClash(existing, it.name);
    // Any sub item already there can be put in a modifier group as this option.
    if (here) { add(here.type === 'subitem' ? plan.kept : plan.notOption, it.name); continue; }
    const made = planned.get(k);
    if (made) {
      if (made.make === 'product') { made.make = 'both'; made.optionRow = it; add(plan.merged, it.name); }
      else if (made.make === 'variants') add(plan.notOption, it.name); // a product with sizes cannot be an option
      else add(plan.twice, it.name);
      continue;
    }
    take(it, 'option');
  }
  return plan;
}

const countWords = (n, one, many) => (n === 1 ? `1 ${one}` : `${n} ${many}`);
const nameList = (list) => (list.length > 5 ? `${list.slice(0, 5).join(', ')} and ${list.length - 5} more` : list.join(', '));

/** The importer's words for everything the plan did not make as the file said ('' when none). */
export function importNameWords(plan) {
  const p = plan || {};
  const out = [];
  const merged = (p.merged || []).filter(Boolean);
  if (merged.length) {
    const one = merged.length === 1;
    out.push(`${countWords(merged.length, 'item is on sale and also an option', 'items are on sale and also options')} in this menu, so ${one ? 'it was' : 'each was'} added once, as a sub item that is sold alone: ${nameList(merged)}.`);
  }
  const twice = (p.twice || []).filter(Boolean);
  if (twice.length) {
    const one = twice.length === 1;
    out.push(`${countWords(twice.length, 'item was', 'items were')} in the menu twice, so ${one ? 'it was' : 'each was'} added once: ${nameList(twice)}.`);
  }
  const kept = importKeptWords(p.kept);
  if (kept) out.push(kept);
  const optionOnly = (p.optionOnly || []).filter(Boolean);
  if (optionOnly.length) {
    const one = optionOnly.length === 1;
    out.push(`${countWords(optionOnly.length, 'item is already a sub item here, used only as an option', 'items are already sub items here, used only as options')}, so ${one ? 'it is' : 'they are'} not on sale and ${one ? 'was' : 'were'} not added again: ${nameList(optionOnly)}. To sell ${one ? 'it' : 'one'}, open it on the Items tab, switch on Also sell standalone and check its price.`);
  }
  const notOption = (p.notOption || []).filter(Boolean);
  if (notOption.length) {
    const one = notOption.length === 1;
    out.push(`${countWords(notOption.length, 'option was', 'options were')} not made, because ${one ? 'a product already has its name' : 'products already have their names'}: ${nameList(notOption)}. To use ${one ? 'that product' : 'one of them'} as an option too, open it, tap Sub item and switch Sold alone on.`);
  }
  return out.join(' ');
}

/** True when the words ask the venue to do something (not only say what was merged). */
export function importNeedsAction(plan) {
  const p = plan || {};
  return !!((p.kept || []).length || (p.optionOnly || []).length || (p.notOption || []).length);
}
