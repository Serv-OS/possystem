/**
 * stock/prepRecord.js: Record made on the Prep page and the Manager app's Prep today (5.12.308).
 *
 * The DONE batches are the only record of what was made. A line is recorded by making its batch and
 * nothing else: no tick, no saved amount, nothing kept on the screen. What is left, and who made what,
 * is read back from the plan (stock_prep_plan_core, 20270130a), so a reload is always right.
 *   1. the stock business day is read now; a new day since the list was loaded records nothing;
 *   2. that day's schedule is turned into its planned batches, less the cooks made to order here;
 *   3. the item's waiting batches are completed in order, each in its own unit, up to the amount made;
 *      anything over goes on the last one. With none waiting, a new batch is made.
 * Each batch is made once in the database (stock_batch_make). The first one carries what this list said
 * was made today (madeSeen): if somebody recorded the item since, nothing moves and the words say who.
 * A waiting batch whose unit cannot be read is left alone; the plan names it (row.unreadable).
 * Every amount here is in the item's base unit.
 */

import { ALREADY_MADE } from './productionRules.js';

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r4 = (v) => Math.round(v * 10000) / 10000;

/**
 * The pure choice. planned = the item's PLANNED batches that day, in order, each
 * { id, planned_qty, perUnitBase } (perUnitBase: base units in one of its unit, null when unreadable).
 * Answer { kind: 'complete', steps: [{ batchId, qty }] } | { kind: 'new', qty, unit } | { kind: 'refuse', words }.
 */
export function recordChoice(row, qty, planned) {
  const q = num(qty);
  const name = row?.name || 'This item';
  if (!(q > 0)) return { kind: 'refuse', words: `Type how much ${name} was made.` };
  const usable = (Array.isArray(planned) ? planned : []).filter((b) => num(b?.perUnitBase) > 0);
  if (usable.length) {
    const steps = [];
    let rest = q;
    for (let i = 0; i < usable.length && rest > 0.00005; i++) {
      const b = usable[i];
      const planBase = num(b.planned_qty) > 0 ? num(b.planned_qty) * b.perUnitBase : rest;
      const take = i === usable.length - 1 ? rest : Math.min(rest, planBase);
      steps.push({ batchId: b.id, qty: r4(take / b.perUnitBase) });
      rest = r4(rest - take);
    }
    return { kind: 'complete', steps };
  }
  if (!row?.siteRecipeId) return { kind: 'refuse', words: `${name} has no recipe at this site. Make it on Produce > Batches.` };
  return { kind: 'new', qty: q, unit: row?.baseUnit || undefined };
}

/**
 * Record one line. deps: { stockDayNow, ensureTodaysPlannedBatches, plannedForItem, completePlannedBatch,
 * produceBatch } (lib/stock/production.js) and isTraining (optional: training mode writes nothing).
 * staffId: the operator signed in on the phone; Back Office is known by its login.
 * Answer { ok, error, reload }: reload, the list is out of date (a new day, or somebody else recorded it).
 */
export async function recordPrepLine({ siteId, row, qty, today, staffId = null, skipScheduleIds = [] }, deps) {
  if (!siteId || !row) return { ok: false, error: 'No site picked.' };
  if (deps.isTraining?.()) return { ok: true, training: true, error: null };
  const said = (e) => e?.message || String(e);
  const d = await deps.stockDayNow(siteId);
  if (d?.error || !d?.data) return { ok: false, error: `${d?.error ? said(d.error) : 'The day could not be read.'} Nothing was recorded.` };
  const day = d.data;
  if (day !== today) return { ok: false, reload: true, error: 'A new day has started since this list was opened. Nothing was recorded. Check the new list and record again.' };
  try { await deps.ensureTodaysPlannedBatches(siteId, { skipScheduleIds, day }); } catch { /* the read below still decides */ }
  let planned = [];
  if (row.outputItemId) {
    const r = await deps.plannedForItem(siteId, row.outputItemId, day);
    if (r?.error) return { ok: false, error: `Could not read the batches waiting for ${row.name}. Nothing was recorded.` };
    planned = r?.data || [];
  }
  const c = recordChoice(row, qty, planned);
  if (c.kind === 'refuse') return { ok: false, error: c.words };
  const madeSeen = num(row?.made?.qty);
  if (c.kind === 'new') {
    const r = await deps.produceBatch({ recipeId: row.siteRecipeId, actualQty: c.qty, outputUnit: c.unit, notes: 'Prep page', staffId, madeSeen }, siteId);
    return r?.error ? { ok: false, reload: r.error.code === ALREADY_MADE, error: said(r.error) } : { ok: true, error: null };
  }
  for (let i = 0; i < c.steps.length; i++) {
    const s = c.steps[i];
    // only the first is checked against the list: the next ones follow this person's own batches
    const r = await deps.completePlannedBatch(s.batchId, s.qty, siteId, { staffId, madeSeen: i === 0 ? madeSeen : null });
    if (r?.error) {
      return { ok: false, reload: i > 0 || r.error.code === ALREADY_MADE, error: i === 0 ? said(r.error) : `${row.name}: ${i} of ${c.steps.length} batches recorded, then it stopped. ${said(r.error)}` };
    }
  }
  return { ok: true, error: null };
}
