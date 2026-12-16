/**
 * stock/production.js — production batches (make-here replenishment).
 *
 * Completing a batch posts to the ledger via post_stock_movement:
 *   • PRODUCTION_CONSUME (negative) for each recipe component at its current cost
 *   • PRODUCTION_OUTPUT  (positive) for the made item, valued at consumed-cost ÷
 *     actual output, so the made item is replenished at real production cost.
 * Idempotent per (batch, item) so a retried completion never double-posts.
 *
 * Gap C: an item a site makes to order (stock_co_item_sites.supply_mode 'to_order') is never logged
 * as a batch there. produceBatch and completePlannedBatch refuse it in words (code MADE_TO_ORDER)
 * before anything is written, and ensureTodaysPlannedBatches plans no batch for it (on a paired
 * Manager app device, which cannot read the site row, through the skipScheduleIds the snapshot marks).
 * 5.12.308: the database makes the batch (stock_batch_make, 20270130a): it claims the batch, moves the
 * stock and marks it done with who, in one transaction, so two people recording one batch move stock
 * once and the second is told who was first (code ALREADY_MADE). On a database without that function
 * the steps below run from here as they always did.
 * The rules and the words are in batchHowRules.js. A failed read of the site row never stops a batch.
 */

import { supabase, isMock, getLocationId, getActiveLocationSync } from '../supabase';
import { getLocationConfig, buildScheduleCtx } from '../locationTime';
import { convert } from './conversion.js';
import { toBase } from './uom.js';
import { batchRow, resolveBatchOutput, unitToBase, batchMoves, alreadyMadeWords, ALREADY_MADE } from './productionRules.js';
import { isMissingFunctionError } from './phase0Rules.js';
import { needsUpdateError } from './companyData.js';
import { localeTimeString } from '../../../supabase/functions/_shared/venueDates.js';
import { componentUnitCost } from './costing.js';
import { buildCostingCtx } from './recipes.js';
import { postStockMovement } from './data.js';
import { readSupplyModes, schedulesToPlan, madeToOrderError, TO_ORDER } from './batchHowRules.js';

const nowIso = () => new Date().toISOString();

// Gap C (batchHowRules.js): true when this made item is Made to order at this site. A failed read is
// false: it never stops a kitchen logging a batch.
async function madeToOrderHere(locationId, itemId) {
  if (!itemId) return false;
  const modes = await readSupplyModes(supabase, locationId, [itemId]);
  return modes[String(itemId)] === TO_ORDER;
}
async function ensureLoc(locationId) {
  if (!locationId || locationId === 'loc-demo') locationId = getActiveLocationSync();
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId().catch(() => null);
  if (!locationId || locationId === 'loc-demo') return null;
  return locationId;
}

const batchFromRow = (r) => ({
  id: r.id, locationId: r.location_id, recipeId: r.recipe_id, outputItemId: r.output_item_id,
  outputName: r.output_name, plannedQty: r.planned_qty == null ? null : Number(r.planned_qty),
  actualQty: r.actual_qty == null ? null : Number(r.actual_qty), outputUnit: r.output_unit,
  status: r.status, theoreticalCost: r.theoretical_cost == null ? null : Number(r.theoretical_cost),
  actualCost: r.actual_cost == null ? null : Number(r.actual_cost),
  outputUnitCost: r.output_unit_cost == null ? null : Number(r.output_unit_cost),
  lotCode: r.lot_code, expiryAt: r.expiry_at, producedAt: r.produced_at, notes: r.notes, createdAt: r.created_at,
  scheduleId: r.schedule_id || null, plannedFor: r.planned_for || null, dueTime: r.due_time || null,
  madeBy: r.produced_by_name || null,
});

const newId = () => {
  try { if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID(); } catch { /* an older web view */ }
  return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
};

async function alreadyError(locationId, name, ans) {
  let at = '';
  try {
    const cfg = await getLocationConfig(locationId);
    if (ans?.at && cfg?.timezone) at = localeTimeString(new Date(ans.at), { hour: '2-digit', minute: '2-digit', timeZone: cfg.timezone }, cfg.currency);
  } catch { /* the words stand without the time */ }
  const err = new Error(alreadyMadeWords(name, ans, at));
  err.code = ALREADY_MADE;
  err.made = { by: ans?.by || null, at: ans?.at || null, qty: ans?.already ? ans?.qty ?? null : null, unit: ans?.unit || null };
  return err;
}

/**
 * Make a batch in the database, once. { data, error }, or null when the database does not have the
 * function: the caller then runs the steps itself. madeSeen (the Prep page and the Manager app's Prep
 * today: what their list says was made today) always needs the function: without it nothing is recorded.
 */
async function makeOnServer({ locationId, batchId, fresh = null, name, qty, unit, plan, outputItemId, staffId = null, madeSeen = null }) {
  let res;
  try {
    res = await supabase.rpc('stock_batch_make', {
      p_loc: locationId, p_batch: batchId, p_new: fresh,
      p_made: { qty: Number(qty), unit, total_cost: plan.totalCost, unit_cost: plan.outputUnitCost },
      p_moves: batchMoves(plan, outputItemId), p_staff: staffId, p_seen: madeSeen,
    });
  } catch (e) { res = { data: null, error: e }; }
  if (res.error) {
    if (isMissingFunctionError(res.error)) return madeSeen == null ? null : { data: null, error: needsUpdateError(res.error) };
    return { data: null, error: res.error };
  }
  if (res.data?.ok !== true) return { data: null, error: await alreadyError(locationId, name, res.data) };
  return { data: batchFromRow(res.data.batch), error: null };
}

/** The stock business day of a site now (stock_prep_today). { data: 'yyyy-mm-dd', error }. */
export const stockDayNow = async (locationId) => {
  if (isMock || !supabase || !locationId) return { data: null, error: new Error('No site picked.') };
  let res;
  try { res = await supabase.rpc('stock_prep_today', { p_loc: locationId }); } catch (e) { res = { data: null, error: e }; }
  if (res.error) return { data: null, error: isMissingFunctionError(res.error) ? needsUpdateError(res.error) : res.error };
  return { data: res.data?.business_day || null, error: null };
};

/**
 * The PLANNED batches of one made item on one day, first due first, each with how much of the item's base
 * unit one of its own unit is (perUnitBase; null when that unit cannot be read: the batch is left alone).
 */
export const plannedForItem = async (locationId, itemId, day) => {
  if (isMock || !supabase || !locationId || !itemId || !day) return { data: [], error: null };
  const { data: bs, error } = await supabase.from('production_batches').select('id, recipe_id, output_unit, planned_qty, due_time, created_at')
    .eq('location_id', locationId).eq('output_item_id', itemId).eq('status', 'PLANNED').eq('planned_for', day)
    .order('due_time', { ascending: true, nullsFirst: false }).order('created_at').limit(20);
  if (error) return { data: [], error };
  if (!(bs || []).length) return { data: [], error: null };
  const recipeIds = [...new Set(bs.map((b) => b.recipe_id).filter(Boolean))];
  const [{ data: recs }, ctx] = await Promise.all([
    recipeIds.length ? supabase.from('recipes').select('id, yield_qty, yield_unit').eq('location_id', locationId).in('id', recipeIds) : Promise.resolve({ data: [] }),
    buildCostingCtx(locationId),
  ]);
  const recBy = Object.fromEntries((recs || []).map((r) => [r.id, r]));
  return { data: bs.map((b) => ({ ...b, perUnitBase: unitToBase(b.output_unit, recBy[b.recipe_id], ctx.itemsById?.[itemId] || {}) })), error: null };
};

export const fetchBatches = async (locationId = null, limit = 100) => {
  if (isMock || !supabase) return { data: [], error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { data: [], error: null };
  const { data, error } = await supabase.from('production_batches').select('*')
    .eq('location_id', locationId).order('created_at', { ascending: false }).limit(limit);
  return { data: (data || []).map(batchFromRow), error };
};

/**
 * Compute a batch plan for `actualQty` of a recipe's output (pure-ish; needs ctx).
 * Returns { outputBase, outputUnitCost, totalCost, consume:[{itemId,qtyBase,unitCost}] }.
 */
export function planBatch(recipe, lines, actualQty, outputUnit, ctx) {
  const outItem = ctx.itemsById[recipe.outputItemId];
  if (!outItem) throw new Error('Output stock item not found');
  const conv = { itemConversions: outItem.itemConversions || [] };
  const yieldBase = convert(Number(recipe.yieldQty) || 1, recipe.yieldUnit || outItem.baseUnit, outItem.baseUnit, conv);
  const outputBase = convert(Number(actualQty), outputUnit || recipe.yieldUnit || outItem.baseUnit, outItem.baseUnit, conv);
  if (!(outputBase > 0) || !(yieldBase > 0)) throw new Error('Invalid yield/output quantity');
  const scale = outputBase / yieldBase;
  const wf = 1 + (Number(recipe.wastagePct) || 0) / 100;
  const consume = [];
  let totalCost = 0;
  for (const l of lines || []) {
    const comp = ctx.itemsById[l.componentItemId];
    if (!comp) continue;
    // v5.11.65: toBase, as costing does, so a line written in a pack unit ("@<formatId>", the
    // Recipes screen offers Keg / Case / Bottle) plans and completes instead of failing here.
    const base = toBase(Number(l.qty), l.unit, comp);
    const usable = (l.usablePct == null ? 100 : Number(l.usablePct)) / 100;
    if (!(usable > 0)) continue;
    const qtyBase = (base / usable) * wf * scale;
    const unitCost = componentUnitCost(l.componentItemId, ctx);
    consume.push({ itemId: l.componentItemId, qtyBase, unitCost });
    totalCost += qtyBase * unitCost;
  }
  return { outputBase, outputUnitCost: totalCost / outputBase, totalCost, consume };
}

/** Preview a batch's cost/consumption without writing (for the UI). */
export const previewBatch = async (recipeId, actualQty, outputUnit, locationId = null) => {
  if (isMock || !supabase) return { error: 'mock' };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { error: 'No location' };
  const [{ data: rec }, { data: lines }, ctx] = await Promise.all([
    supabase.from('recipes').select('*').eq('location_id', locationId).eq('id', recipeId).maybeSingle(),
    supabase.from('recipe_lines').select('*').eq('location_id', locationId).eq('recipe_id', recipeId).order('sort_order'),
    buildCostingCtx(locationId),
  ]);
  if (!rec) return { error: 'Recipe not found' };
  const recipe = { outputItemId: rec.output_item_id, yieldQty: Number(rec.yield_qty), yieldUnit: rec.yield_unit, wastagePct: Number(rec.wastage_pct) || 0 };
  const mappedLines = (lines || []).map(l => ({ componentItemId: l.component_item_id, qty: Number(l.qty), unit: l.unit, usablePct: l.usable_pct == null ? 100 : Number(l.usable_pct) }));
  try { return { plan: planBatch(recipe, mappedLines, actualQty, outputUnit, ctx), recipe: rec }; }
  catch (e) { return { error: e.message }; }
};

/**
 * Create and complete a production batch in one step: posts consume/output
 * movements and writes the COMPLETED batch row. Returns { data: batch, error }.
 */

/**
 * THE SCHEDULE BUILDS THE BATCHES. (v5.5.933)
 * For every active, recipe-linked prep_schedule row that cooks TODAY, ensure exactly one
 * production_batches row exists (status PLANNED, planned qty/unit/due time from the plan).
 * Idempotent by construction: a unique index on (location, schedule, day) means racing
 * callers — the Batches screen, the Manager app, tomorrow's reload — cannot double-plan.
 * Never throws: planning failing must not take down the screen that called it.
 * skipScheduleIds (gap C): schedule rows to leave out, whatever the read of how the site gets the
 * item says. The Manager app passes the cooks its snapshot marks made to order: a paired device
 * cannot read the site rows itself, so without them it would plan a batch nobody can complete.
 */
export const ensureTodaysPlannedBatches = async (locationId = null, { skipScheduleIds = [], day = null } = {}) => {
  if (isMock || !supabase) return { data: 0, error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { data: 0, error: null };
  // v5.7.22 — plan against the VENUE's calendar day and weekday, never the
  // device clock (the old toISOString() date was UTC — a third clock again).
  // 5.12.308: the Prep page passes the stock business day its list is for, so before the day starts
  // (after midnight) its cooks are planned and matched on that day.
  const asked = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
  const ctx = asked ? null : buildScheduleCtx((await getLocationConfig(locationId))?.timezone);
  const dow = asked ? new Date(`${asked}T00:00:00Z`).getUTCDay() : ctx.isoDay % 7; // ISO 1=Mon..7=Sun → JS 0=Sun..6=Sat (prep_schedule stores JS dow)
  const ymd = asked || ctx.ymd;
  const { data: scheds } = await supabase.from('prep_schedule')
    .select('id, name, qty, unit, due_time, days_of_week, recipe_id, output_item_id')
    .eq('location_id', locationId).eq('active', true).not('recipe_id', 'is', null);
  const today = (scheds || []).filter((sc) => {
    const days = Array.isArray(sc.days_of_week) && sc.days_of_week.length ? sc.days_of_week : [0,1,2,3,4,5,6];
    return days.includes(dow);
  });
  // Gap C: no batch is planned for an item this site makes to order (a sale takes its ingredients).
  // A schedule row with no made item of its own is read through its recipe.
  let byRecipe = {};
  const noItem = [...new Set(today.filter((sc) => !sc.output_item_id && sc.recipe_id).map((sc) => sc.recipe_id))];
  if (noItem.length) {
    try {
      const { data: recs } = await supabase.from('recipes').select('id, output_item_id').eq('location_id', locationId).in('id', noItem);
      byRecipe = Object.fromEntries((recs || []).filter((r) => r.output_item_id).map((r) => [r.id, r.output_item_id]));
    } catch { byRecipe = {}; }
  }
  const items = [...today.map((sc) => sc.output_item_id), ...Object.values(byRecipe)].filter(Boolean);
  const modes = items.length ? await readSupplyModes(supabase, locationId, items) : {};
  let created = 0;
  for (const sc of schedulesToPlan(today, modes, byRecipe, skipScheduleIds)) {
    const { error } = await supabase.from('production_batches').insert({
      location_id: locationId, schedule_id: sc.id, planned_for: ymd, due_time: sc.due_time || null,
      recipe_id: sc.recipe_id, output_item_id: sc.output_item_id || null, output_name: sc.name,
      planned_qty: sc.qty == null ? null : Number(sc.qty), output_unit: sc.unit || 'each', status: 'PLANNED',
    });
    if (!error) created++;   // unique-index conflict = already planned today: exactly the idea
  }
  return { data: created, error: null };
};

async function logScheduledCook(locationId, b, rec, actualQty, madeBy) {
  if (!b.schedule_id || !b.planned_for) return;
  try {
    await supabase.from('prep_log').upsert({
      location_id: locationId, schedule_id: b.schedule_id, name: b.output_name || rec.name || 'Prep',
      prep_date: b.planned_for, actual_qty: Number(actualQty), unit: b.output_unit || rec.yield_unit || null,
      recorded_by_name: madeBy || 'Back Office', recorded_at: nowIso(),
    }, { onConflict: 'location_id,schedule_id,prep_date', ignoreDuplicates: true });
  } catch { /* the batch is complete; the Manager app catches up on its next snapshot */ }
}

/**
 * Complete a PLANNED batch: staff enter what was actually made; ingredients are consumed
 * and the output stocked against THIS row (movement keys carry this batch id, so a retry
 * cannot double-move). This is the only path from PLANNED to COMPLETED.
 */
export const completePlannedBatch = async (batchId, actualQty, locationId = null, { staffId = null, madeSeen = null } = {}) => {
  if (isMock || !supabase) return { data: null, error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { data: null, error: new Error('No locationId') };
  const { data: b } = await supabase.from('production_batches').select('*')
    .eq('location_id', locationId).eq('id', batchId).maybeSingle();
  if (!b) return { data: null, error: new Error('Batch not found') };
  if (b.status === 'COMPLETED') return { data: null, error: await alreadyError(locationId, b.output_name || 'This batch', { already: true, by: b.produced_by_name, at: b.produced_at, qty: b.actual_qty, unit: b.output_unit }) };
  if (!b.recipe_id) return { data: null, error: new Error('This batch has no recipe linked') };

  const [{ data: rec }, { data: lines }, ctx] = await Promise.all([
    supabase.from('recipes').select('*').eq('location_id', locationId).eq('id', b.recipe_id).maybeSingle(),
    supabase.from('recipe_lines').select('*').eq('location_id', locationId).eq('recipe_id', b.recipe_id).order('sort_order'),
    buildCostingCtx(locationId),
  ]);
  if (!rec?.output_item_id) return { data: null, error: new Error('Recipe has no output stock item') };
  // Gap C: a made to order item is never logged as a batch here (nothing is written; the plan stays)
  if (await madeToOrderHere(locationId, rec.output_item_id)) {
    return { data: null, error: madeToOrderError(ctx.itemsById?.[rec.output_item_id]?.name || b.output_name || rec.name) };
  }
  const recipe = { outputItemId: rec.output_item_id, yieldQty: Number(rec.yield_qty), yieldUnit: rec.yield_unit, wastagePct: Number(rec.wastage_pct) || 0 };
  const mappedLines = (lines || []).map(l => ({ componentItemId: l.component_item_id, qty: Number(l.qty), unit: l.unit, usablePct: l.usable_pct == null ? 100 : Number(l.usable_pct) }));
  // v5.11.65: the schedule's unit is READ, never guessed (productionRules.resolveBatchOutput,
  // tested). 'batch' is one recipe yield, a pack name is its size, each/portions only on an item
  // counted in each; anything else is refused in words. v5.5.934 walked fallbacks instead, which
  // completed 2 batches of 10 l soup as 2 litres and 10 portions as 10 litres.
  const outItem = ctx.itemsById[rec.output_item_id] || {};
  let plan;
  try {
    const out = resolveBatchOutput({ outputUnit: b.output_unit, actualQty, recipe: { yieldQty: recipe.yieldQty, yieldUnit: recipe.yieldUnit },
      item: { name: outItem.name || b.output_name || rec.name, baseUnit: outItem.baseUnit, formats: outItem.formats || [] } });
    plan = planBatch(recipe, mappedLines, out.qty, out.unit, ctx);
  } catch (e) { return { data: null, error: new Error(`Cannot work out the quantity: ${e.message}`) }; }

  const srv = await makeOnServer({ locationId, batchId, name: outItem.name || b.output_name || rec.name, qty: actualQty, unit: b.output_unit, plan, outputItemId: rec.output_item_id, staffId, madeSeen });
  if (srv?.error) return srv;
  if (srv) { await logScheduledCook(locationId, b, rec, actualQty, srv.data.madeBy); return srv; }

  for (const c of plan.consume) {
    if (!(c.qtyBase > 0)) continue;
    await postStockMovement({
      inventoryItemId: c.itemId, qtyBase: -c.qtyBase, movementType: 'PRODUCTION_CONSUME', unitCost: c.unitCost,
      sourceType: 'production_batch', sourceId: batchId, idempotencyKey: `batch:${batchId}:consume:${c.itemId}`,
    }, locationId);
  }
  await postStockMovement({
    inventoryItemId: rec.output_item_id, qtyBase: plan.outputBase, movementType: 'PRODUCTION_OUTPUT',
    unitCost: plan.outputUnitCost, sourceType: 'production_batch', sourceId: batchId,
    idempotencyKey: `batch:${batchId}:output`,
  }, locationId);

  const { data: done, error } = await supabase.from('production_batches').update({
    status: 'COMPLETED', actual_qty: Number(actualQty), output_item_id: rec.output_item_id,
    actual_cost: plan.totalCost, theoretical_cost: plan.totalCost, output_unit_cost: plan.outputUnitCost,
    produced_at: nowIso(), updated_at: nowIso(),
  }).eq('location_id', locationId).eq('id', batchId).select().maybeSingle();
  // v5.11.64 — a scheduled cook completed from Back Office is DONE in the Manager app too.
  // The Manager Kitchen tab reads "done today" from prep_log; this path never wrote one, so
  // a batch finished here stayed due/overdue on the phone all day. ignoreDuplicates keeps
  // the Manager Record row (with the operator's name) when it got there first. Best effort:
  // the stock is already moved, a log hiccup must not fail the completion.
  if (!error) await logScheduledCook(locationId, b, rec, actualQty, null);
  return { data: done ? batchFromRow(done) : null, error };
};

export const produceBatch = async ({ recipeId, actualQty, outputUnit, lotCode, expiryAt, notes, staffId = null, madeSeen = null }, locationId = null) => {
  if (isMock || !supabase) return { data: null, error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { data: null, error: new Error('No locationId') };

  const [{ data: rec }, { data: lines }, ctx] = await Promise.all([
    supabase.from('recipes').select('*').eq('location_id', locationId).eq('id', recipeId).maybeSingle(),
    supabase.from('recipe_lines').select('*').eq('location_id', locationId).eq('recipe_id', recipeId).order('sort_order'),
    buildCostingCtx(locationId),
  ]);
  if (!rec) return { data: null, error: new Error('Recipe not found') };
  if (!rec.output_item_id) return { data: null, error: new Error('This recipe has no output stock item') };
  // Gap C: a made to order item is never logged as a batch here (refused before the batch row is made)
  if (await madeToOrderHere(locationId, rec.output_item_id)) {
    return { data: null, error: madeToOrderError(ctx.itemsById?.[rec.output_item_id]?.name || rec.name) };
  }
  const outUnit = outputUnit || rec.yield_unit;
  const recipe = { outputItemId: rec.output_item_id, yieldQty: Number(rec.yield_qty), yieldUnit: rec.yield_unit, wastagePct: Number(rec.wastage_pct) || 0 };
  const mappedLines = (lines || []).map(l => ({ componentItemId: l.component_item_id, qty: Number(l.qty), unit: l.unit, usablePct: l.usable_pct == null ? 100 : Number(l.usable_pct) }));

  let plan;
  try { plan = planBatch(recipe, mappedLines, actualQty, outUnit, ctx); }
  catch (e) { return { data: null, error: e }; }

  const itemName = ctx.itemsById?.[rec.output_item_id]?.name || rec.name || 'This item';
  const srv = await makeOnServer({ locationId, batchId: newId(), name: itemName, qty: actualQty, unit: outUnit, plan, outputItemId: rec.output_item_id, staffId, madeSeen,
    fresh: {
      recipe_id: recipeId, output_name: itemName,
      planned_qty: Number(rec.yield_qty) || null,
      lot_code: lotCode || null, expiry_at: expiryAt || null, notes: notes || null,
    } });
  if (srv) return srv;

  // Create the batch row first so its id keys the idempotent movements. v5.11.65: the row is
  // built by productionRules.batchRow (tested). planned_qty and actual_qty had been swallowed by
  // a trailing comment here, so every batch made this way had no quantities at all. ONE name
  // everywhere (v5.5.935): the stock item's, which buildCostingCtx now carries.
  const { data: inserted, error: insErr } = await supabase.from('production_batches').insert(batchRow({
    locationId, recipeId, outputItemId: rec.output_item_id,
    outputName: ctx.itemsById?.[rec.output_item_id]?.name || rec.name || null,
    plannedQty: rec.yield_qty, actualQty, outputUnit: outUnit, plan, lotCode, expiryAt, notes, producedAt: nowIso(),
  })).select().maybeSingle();
  if (insErr || !inserted) return { data: null, error: insErr || new Error('Could not create batch') };
  const batchId = inserted.id;

  // Post consume movements (negative), then the output (positive). Idempotent.
  for (const c of plan.consume) {
    if (!(c.qtyBase > 0)) continue;
    await postStockMovement({
      inventoryItemId: c.itemId, qtyBase: -c.qtyBase, movementType: 'PRODUCTION_CONSUME', unitCost: c.unitCost,
      sourceType: 'production_batch', sourceId: batchId, idempotencyKey: `batch:${batchId}:consume:${c.itemId}`,
    }, locationId);
  }
  await postStockMovement({
    inventoryItemId: rec.output_item_id, qtyBase: plan.outputBase, movementType: 'PRODUCTION_OUTPUT',
    unitCost: plan.outputUnitCost, sourceType: 'production_batch', sourceId: batchId,
    idempotencyKey: `batch:${batchId}:output`,
  }, locationId);

  const { data: done } = await supabase.from('production_batches')
    .update({ status: 'COMPLETED', updated_at: nowIso() }).eq('location_id', locationId).eq('id', batchId).select().maybeSingle();
  return { data: batchFromRow(done || inserted), error: null };
};
