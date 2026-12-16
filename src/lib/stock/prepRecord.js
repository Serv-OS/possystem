/**
 * stock/prepRecord.js: Record made on the Prep page and the Manager app's Prep today (5.12.308).
 *
 * A line of the prep plan is recorded through the batch paths that already move stock, never a new one:
 *   - today's schedule is turned into its planned batches first (ensureTodaysPlannedBatches), so the
 *     Batches To make list and the Prep page are the same work;
 *   - one planned batch of the item waiting today: THAT batch is completed (completePlannedBatch);
 *   - none: a new batch is made (produceBatch, the New batch card's path);
 *   - two or more waiting: nothing is written; the words send the cook to Batches > To make, so no
 *     batch can be made twice.
 * The plan amount is in the item's base unit. A planned batch keeps its own unit: 'batch' is turned
 * into batches, the base unit is kept; any other unit is left for Batches > To make, in words.
 * The prep tick (stock_prep_tick, the Done record of the plan) is written after, best effort.
 */

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

/**
 * The pure choice: what to do for a line. planned = today's PLANNED batches of the item, each
 * { id, output_unit }. Answer { kind: 'complete', batchId, qty } | { kind: 'new', qty, unit } | { kind: 'refuse', words }.
 */
export function recordChoice(row, qty, planned) {
  const q = num(qty);
  const name = row?.name || 'This item';
  if (!(q > 0)) return { kind: 'refuse', words: `Type how much ${name} was made.` };
  const waiting = Array.isArray(planned) ? planned : [];
  if (waiting.length > 1) return { kind: 'refuse', words: `${name} has ${waiting.length} batches waiting on Produce > Batches > To make. Finish them there.` };
  if (waiting.length === 1) {
    const b = waiting[0];
    const u = String(b?.output_unit || '').trim().toLowerCase();
    const base = String(row?.baseUnit || row?.unit || '').trim().toLowerCase();
    if ((u === 'batch' || u === 'batches') && num(row?.batch) > 0) return { kind: 'complete', batchId: b.id, qty: Math.round((q / num(row.batch)) * 10000) / 10000 };
    if (u === base && u !== '') return { kind: 'complete', batchId: b.id, qty: q };
    return { kind: 'refuse', words: `${name} has a batch waiting on Produce > Batches > To make in another unit. Finish it there.` };
  }
  if (!row?.siteRecipeId) return { kind: 'refuse', words: `${name} has no recipe at this site. Make it on Produce > Batches.` };
  return { kind: 'new', qty: q, unit: row?.baseUnit || undefined };
}

/**
 * Record one line. deps: { supabase, ensureTodaysPlannedBatches, completePlannedBatch, produceBatch, prepTick, isTraining }
 * (injected so the choice is tested without a database). Answer { ok, words, error }.
 */
export async function recordPrepLine({ siteId, row, qty, today }, deps) {
  if (!siteId || !row) return { ok: false, error: 'No site picked.' };
  // Training mode on this device: nothing is written, as the Manager app's other recorders (lib/prep.js)
  if (deps.isTraining?.()) return { ok: true, training: true, error: null };
  try { await deps.ensureTodaysPlannedBatches(siteId); } catch { /* the read below still decides */ }
  let planned = [];
  if (row.outputItemId) {
    const { data, error } = await deps.supabase.from('production_batches').select('id, output_unit')
      .eq('location_id', siteId).eq('output_item_id', row.outputItemId).eq('status', 'PLANNED').eq('planned_for', today).limit(5);
    if (error) return { ok: false, error: `Could not read the batches waiting for ${row.name}. Nothing was recorded.` };
    planned = data || [];
  }
  const c = recordChoice(row, qty, planned);
  if (c.kind === 'refuse') return { ok: false, error: c.words };
  const r = c.kind === 'complete'
    ? await deps.completePlannedBatch(c.batchId, c.qty, siteId)
    : await deps.produceBatch({ recipeId: row.siteRecipeId, actualQty: c.qty, outputUnit: c.unit, notes: 'Prep page' }, siteId);
  if (r?.error) return { ok: false, error: r.error.message || String(r.error) };
  if (row.recipeId && deps.prepTick) {
    try { await deps.prepTick(siteId, row.recipeId, num(qty)); } catch { /* the batch is made; the tick is the plan's own note */ }
  }
  return { ok: true, error: null };
}
