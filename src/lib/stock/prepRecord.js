/**
 * stock/prepRecord.js: Record made on the Prep page and the Manager app's Prep today (5.12.308).
 *
 * A line of the prep plan is recorded through the batch paths that already move stock, never a new one:
 *   1. the business day is read again; a new day since the list was loaded stops here (the caller
 *      reloads the list and says so), so a cook is never matched against the wrong day;
 *   2. that day's schedule is turned into its planned batches (ensureTodaysPlannedBatches, on that same
 *      day, leaving out the cooks made to order here: skipScheduleIds), so Batches > To make and the Prep
 *      page are the same work;
 *   3. the item's PLANNED batches that day are completed in order, up to the amount made, each in its own
 *      unit (completePlannedBatch); anything made beyond them goes on the last one. With none waiting a
 *      new batch is made (produceBatch, the New batch card's path). A waiting batch whose unit cannot be
 *      read is left alone; when every waiting batch is like that nothing is written and the words say why;
 *   4. the done record: the day's amount is kept as it stood before (a plan change, so the line never
 *      offers the full amount again) and the prep tick says who made how much (afterMade).
 * Every amount here is in the item's base unit.
 */

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r4 = (v) => Math.round(v * 10000) / 10000;

/** What is still to make today: the day's amount less what was made today (never below 0). */
export const leftToday = (row) => Math.max(0, r4(num(row?.make?.[0]) - num(row?.doneQty)));

/**
 * The pure choice. planned = the item's PLANNED batches that day, in order, each
 * { id, output_unit, planned_qty, perUnitBase } (perUnitBase: base units in one of its unit, null when
 * unreadable). Answer { kind: 'complete', steps: [{ batchId, qty }], left: [ids] } | { kind: 'new', qty, unit }
 * | { kind: 'refuse', words }.
 */
export function recordChoice(row, qty, planned) {
  const q = num(qty);
  const name = row?.name || 'This item';
  if (!(q > 0)) return { kind: 'refuse', words: `Type how much ${name} was made.` };
  const waiting = Array.isArray(planned) ? planned : [];
  const usable = waiting.filter((b) => num(b?.perUnitBase) > 0);
  if (waiting.length && !usable.length) {
    return { kind: 'refuse', words: `${name} has ${waiting.length === 1 ? 'a batch' : `${waiting.length} batches`} waiting on Produce > Batches > To make in a unit that cannot be read (${[...new Set(waiting.map((b) => b?.output_unit || 'no unit'))].join(', ')}). Record it there, or fix the unit on the prep schedule. Nothing was recorded.` };
  }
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
    const done = new Set(steps.map((x) => x.batchId));
    return { kind: 'complete', steps, left: waiting.filter((b) => !done.has(b.id)).map((b) => b.id) };
  }
  if (!row?.siteRecipeId) return { kind: 'refuse', words: `${name} has no recipe at this site. Make it on Produce > Batches.` };
  return { kind: 'new', qty: q, unit: row?.baseUnit || undefined };
}

/**
 * Record one line. deps:
 *   businessDay(siteId)          the stock business day now (or null when it cannot be read)
 *   ensureTodaysPlannedBatches(siteId, { skipScheduleIds, day })
 *   plannedForItem(siteId, itemId, day)   { data: [...], error }
 *   completePlannedBatch(id, qty, siteId), produceBatch(args, siteId)
 *   afterMade({ siteId, row, qty, day, plannedFull })   the plan change and the tick; { error } on a miss
 *   isTraining()                 optional: training mode writes nothing
 * Answer { ok, error, newDay, doneWarning }.
 */
export async function recordPrepLine({ siteId, row, qty, today, skipScheduleIds = [] }, deps) {
  if (!siteId || !row) return { ok: false, error: 'No site picked.' };
  if (deps.isTraining?.()) return { ok: true, training: true, error: null };
  const plannedFull = num(row?.make?.[0]);
  // a read that fails says why and records nothing (on the phone this call also proves the PIN)
  let day = today;
  try { day = (await deps.businessDay(siteId)) || today; } catch (e) { return { ok: false, error: e?.message || 'Could not check the day. Nothing was recorded.' }; }
  if (day !== today) return { ok: false, newDay: day, error: 'A new day has started since this list was opened. The list is reloaded: check it and record again.' };
  try { await deps.ensureTodaysPlannedBatches(siteId, { skipScheduleIds, day }); } catch { /* the read below still decides */ }
  let planned = [];
  if (row.outputItemId) {
    const r = await deps.plannedForItem(siteId, row.outputItemId, day);
    if (r?.error) return { ok: false, error: `Could not read the batches waiting for ${row.name}. Nothing was recorded.` };
    planned = r?.data || [];
  }
  const c = recordChoice(row, qty, planned);
  if (c.kind === 'refuse') return { ok: false, error: c.words, cannot: planned.length > 0 };
  if (c.kind === 'complete') {
    for (let i = 0; i < c.steps.length; i++) {
      const s = c.steps[i];
      const r = await deps.completePlannedBatch(s.batchId, s.qty, siteId);
      if (r?.error) {
        const msg = r.error.message || String(r.error);
        return { ok: false, error: i === 0 ? msg : `${row.name}: ${i} of ${c.steps.length} batches recorded, then: ${msg}. Finish it on Produce > Batches > To make.` };
      }
    }
  } else {
    const r = await deps.produceBatch({ recipeId: row.siteRecipeId, actualQty: c.qty, outputUnit: c.unit, notes: 'Prep page' }, siteId);
    if (r?.error) return { ok: false, error: r.error.message || String(r.error) };
  }
  let doneWarning = null;
  try {
    const a = await deps.afterMade?.({ siteId, row, qty: num(qty), day, plannedFull });
    if (a?.error) doneWarning = a.error;
  } catch (e) { doneWarning = e?.message || 'not saved'; }
  if (doneWarning) doneWarning = `${row.name}: the batch is made and stock moved, but the done mark did not save (${doneWarning}). Do not record it again.`;
  return { ok: true, error: null, doneWarning };
}
