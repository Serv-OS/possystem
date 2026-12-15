// supabase/functions/_shared/stockBatchYield.js
//
// Waste by batch (14 Dec 2026). Peter: "there are examples where the team will need to waste something
// that's made in store like a whole tub ... you should be asking for the quantity like a drop down and
// then waste 1 x whatever the batch is". ONE batch of a made in house item is what its batch or prep
// recipe makes (the recipe yield). This file holds the rule that picks that recipe, so the Manager
// app's item read (stockPhone.js, under Deno) and the browser (src/lib/stock/wasteUnits.js re exports
// it) can never pick a different one.
//
// The rule is the database's own made item rule (the made item costing in 20261021a picks
// "order by (recipe_type in ('BATCH', 'PREP')) desc, updated_at desc, id"), kept to batch and prep
// recipes: a menu recipe makes a dish, never a stock item. A live recipe only (archived_at null).
// When the newest recipe has no yield above 0, the item has no batch: an older recipe is never used
// in its place, because it is not what the kitchen makes today.
//
//   batchYieldByItem(rows)  -> { [itemId]: { yieldQty, yieldUnit, recipeId } }
//   rows: recipes rows { id, output_item_id, yield_qty, yield_unit, recipe_type, updated_at, archived_at? }
//
// PURE: no imports, so node --test and Deno both run it.

export const BATCH_RECIPE_TYPES = Object.freeze(['BATCH', 'PREP']);

const newerFirst = (a, b) => {
  const ta = Date.parse(a.updated_at || '') || 0;
  const tb = Date.parse(b.updated_at || '') || 0;
  if (ta !== tb) return tb - ta;
  return String(a.id || '').localeCompare(String(b.id || ''));
};

export function batchYieldByItem(rows) {
  const byItem = {};
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !r.output_item_id || r.archived_at) continue;
    if (!BATCH_RECIPE_TYPES.includes(String(r.recipe_type || '').toUpperCase())) continue;
    (byItem[r.output_item_id] ??= []).push(r);
  }
  const out = {};
  for (const [itemId, list] of Object.entries(byItem)) {
    const r = list.sort(newerFirst)[0];
    const q = Number(r.yield_qty);
    if (!Number.isFinite(q) || q <= 0) continue;
    out[itemId] = { yieldQty: q, yieldUnit: r.yield_unit ? String(r.yield_unit) : null, recipeId: r.id || null };
  }
  return out;
}
