/**
 * Batches and how the site gets the made item (Produce > Batches, and the Manager app's prep tick).
 *
 * Each site says how it gets each made item: Bought in ('bought'), Made here ('batches') or Made to
 * order ('to_order'); the value is supply_mode on the item's site row (stock_co_item_sites). With Made
 * to order a sale takes the raw ingredients off (drainer rule D2) and no stock of the made item should
 * exist, so a batch logged there would take the ingredients off a second time and add stock that no
 * sale ever takes off. No batch of a made to order item is ever logged at that site.
 *
 * WHERE THE GUARD IS (gap C): a batch and its PRODUCTION_OUTPUT movement are written by three paths,
 * all in lib/stock/production.js (no database function and no edge function writes either):
 *   produceBatch            New batch on the Batches screen, and the Manager app tick with no plan
 *   completePlannedBatch    Complete... on a planned batch, and the Manager app tick of a planned cook
 *   ensureTodaysPlannedBatches  the daily plan from the prep schedule
 * The first two refuse a made to order item in words (madeToOrderWords) before anything is written;
 * the third plans no batch for it. The screen adds its own line and greys the button, so a kitchen is
 * told before it presses anything. A planned batch made before an item was switched to Made to order
 * stays under All, says "Made to order here: no batch" in place of Complete, and is never counted in
 * To make (isToMake); Needed today leaves the item out (neededHere).
 *
 * THE MANAGER APP: a paired device is not a Back Office login, so the database lets it write a batch
 * but not read how the site gets an item (stock_co_item_sites is read by Back Office logins only). On
 * a device the read above comes back empty and could not stop anything. So the Manager app's own read,
 * the manager-snapshot edge function, marks each cook madeToOrder. recordPrep (lib/prep.js) logs a
 * marked cook but no batch for it, and hands the daily plan every marked cook to leave out
 * (skipScheduleIds), so a tick of any other cook on a device never plans one either. The app lists the
 * marked cooks on their own, never due or overdue (lib/manager/kitchen.js groupBatches), and after
 * Record says in amber that the cook is logged and no batch is needed (prepTickNote). The red
 * "Logged, but stock was NOT updated" line is kept for a batch that really failed.
 *
 * NOT BATCHES: a Done tick on the Prep list (stock_prep_tick) and on the central kitchen's Production
 * plan (stock_kitchen_tick, also from the Manager app) records who made what and when. Neither writes
 * a batch or moves a stock number, and the Prep list lists Made here items only.
 *
 * A failed read of how the site gets an item never stops a kitchen logging a batch (the batch goes
 * through as before). The guard reads data only, so it is the same for a company with one site and
 * a company with many: an item is refused only where its site row says Made to order.
 *
 * NEVER STUCK: a one site company gets Made to order only through a recipe import's How column; it has
 * no Batch and prep grid and no recipe Sites tab. So its Batches screen reads How too (BatchesSiteHow,
 * for every company), says when an item is made to order, and offers Set to Made here (setMadeHere:
 * stock_batch_set_how, the call the grid makes) to anyone who may change it.
 */

export const TO_ORDER = 'to_order';
export const BOUGHT = 'bought';
/** The code on the error a batch path gives back for a made to order item. */
export const MADE_TO_ORDER = 'MADE_TO_ORDER';
/** The button that sets a made to order item back to Made here at this site. */
export const SET_HERE_LABEL = 'Set to Made here';

const IDS_PER_READ = 100;

/**
 * The supply_mode of each made item at a site: { [site inventory item id]: 'bought' | 'batches' |
 * 'to_order' }. client is the supabase client. Any trouble gives what was read so far: a failed read
 * never stops a kitchen logging a batch.
 */
export async function readSupplyModes(client, siteId, itemIds) {
  const ids = [...new Set((itemIds || []).filter(Boolean).map(String))];
  const out = {};
  if (!client || typeof client.from !== 'function' || !siteId || !ids.length) return out;
  for (let i = 0; i < ids.length; i += IDS_PER_READ) {
    let res;
    try {
      res = await client.from('stock_co_item_sites').select('site_item_id, supply_mode')
        .eq('location_id', String(siteId)).in('site_item_id', ids.slice(i, i + IDS_PER_READ));
    } catch { return out; }
    if (res?.error) return out;
    for (const r of res?.data || []) if (r?.site_item_id && r.supply_mode) out[String(r.site_item_id)] = String(r.supply_mode);
  }
  return out;
}

/** How this recipe's made item is got at the site, or null when it is not known (then nothing is said). */
export function howOf(recipe, modes) {
  const id = recipe?.outputItemId;
  const how = id && modes ? modes[String(id)] : null;
  return how === TO_ORDER || how === BOUGHT || how === 'batches' ? how : null;
}

/** True when a batch of this recipe cannot be logged at the site. */
export const blockedByHow = (recipe, modes) => howOf(recipe, modes) === TO_ORDER;

// A name with real letters, or '' (the screens show a long dash for a missing name: never say it).
const cleanName = (v) => {
  const t = String(v ?? '').trim();
  return /^[\s\u2013\u2014-]*$/.test(t) ? '' : t;
};

/** The words every batch path gives for a made to order item (the toast, the Manager app line). */
export function madeToOrderWords(itemName = '') {
  const name = cleanName(itemName) || 'This item';
  return `${name} is made to order at this site, so a sale takes its ingredients. No batch is logged, so stock is not taken off twice.`;
}

/** The error a batch path gives back for a made to order item (code MADE_TO_ORDER). */
export function madeToOrderError(itemName = '') {
  const e = new Error(madeToOrderWords(itemName));
  e.code = MADE_TO_ORDER;
  return e;
}

/** The Manager app line once a made to order cook is recorded: the expected outcome, said in amber. */
export function madeToOrderLoggedWords(itemName = '') {
  const name = cleanName(itemName) || 'This item';
  return `Logged. ${name} is made to order here, so no batch is needed: a sale takes its ingredients. Not cooked ahead any more? Take it off the Prep schedule in Back Office.`;
}

/**
 * What the Manager app says under a cook once Record is pressed (recordPrep's answer r): { tone, words },
 * or null when there is nothing to say. A made to order cook is the expected outcome ('warn', amber);
 * a batch that really failed is 'bad' (red), so the kitchen can tell the two apart.
 */
export function prepTickNote(r, itemName = '') {
  if (!r || r.ok !== true) return null;
  if (r.madeToOrder === true) return { tone: 'warn', words: madeToOrderLoggedWords(itemName) };
  if (r.already) return { tone: 'warn', words: String(r.already) };   // 5.12.308: recorded by somebody else first
  if (r.produceError) return { tone: 'bad', words: `Logged, but stock was NOT updated: ${String(r.produceError)}` };
  return null;
}

/**
 * The one line under the recipe box: { tone, words } or null when there is nothing to say.
 * who: { canChange, editors } from the stock scope (BatchesSiteHow). Only a company editor can change
 * How (stock_batch_set_how needs company rights), and the How choice is not on this page with one
 * site picked: it is on All sites (the Batch and prep grid) or the Sites tab of the recipe. Everyone
 * else is told who to ask.
 */
export function howNote(recipe, modes, itemName = '', who = {}) {
  const how = howOf(recipe, modes);
  const name = cleanName(itemName) || cleanName(recipe?.name) || 'This item';
  if (how === TO_ORDER) {
    const change = who?.canChange
      ? `To log batches here, press ${SET_HERE_LABEL}.`
      : `To log batches here, ask ${cleanName(who?.editors) || 'head office'} to set it to Made here.`;
    return { tone: 'warn', words: `${name} is made to order at this site, so a sale takes the ingredients and no stock of it is kept. ${change}` };
  }
  if (how === BOUGHT) {
    return { tone: 'info', words: `${name} is bought in at this site. You can still log a batch.` };
  }
  return null;
}

const SET_HERE_FAILED = 'Could not set it to Made here. Reload the page and try again.';

/**
 * Sets the made item of a site recipe back to Made here at this site, so batches can be logged:
 * the recipe's company version from stockApi.recipeDetail (it takes the site recipe's id), then
 * stockApi.batchSetHow (stock_batch_set_how, the call the Batch and prep grid makes; it needs the
 * right to change company recipes). Answer { ok, error }: error in the database's words when refused.
 */
export async function setMadeHere(api, { siteId, recipe } = {}) {
  if (!api || typeof api.recipeDetail !== 'function' || typeof api.batchSetHow !== 'function' || !siteId || !recipe?.id) {
    return { ok: false, error: new Error(SET_HERE_FAILED) };
  }
  let d;
  try { d = await api.recipeDetail(recipe.id); } catch (e) { d = { error: e }; }
  const company = d?.data?.recipe?.id || null;
  if (d?.error || !company) return { ok: false, error: d?.error || new Error(SET_HERE_FAILED) };
  const version = d.data.row_version ?? d.data.recipe.row_version ?? null;
  let r;
  try { r = await api.batchSetHow(company, siteId, 'batches', version); } catch (e) { r = { error: e }; }
  if (r?.error) return { ok: false, error: r.error };
  return { ok: true, error: null };
}

/** The toast once it is set: 'Dough ball is made here now. You can log a batch.' */
export function madeHereWords(itemName = '') {
  return `${cleanName(itemName) || 'This item'} is made here now. You can log a batch.`;
}

/** What the recipe list shows beside a made to order recipe. */
export const TO_ORDER_TAG = ' (made to order)';
/** What a planned batch of a made to order item shows in the queue, in place of Complete. */
export const TO_ORDER_QUEUE = 'Made to order here: no batch';

/** The made item of each schedule row: its own output_item_id, else its recipe's (byRecipe: recipe id to item id). */
export function scheduleItems(scheds, byRecipe = {}) {
  return (scheds || []).map((s) => (s?.output_item_id ? String(s.output_item_id) : (s?.recipe_id && byRecipe[s.recipe_id] ? String(byRecipe[s.recipe_id]) : null)));
}

/**
 * The schedule rows to plan a batch for today: every row whose made item is not Made to order here.
 * skipIds: schedule ids the caller already knows are made to order (the Manager app's snapshot marks,
 * which a paired device cannot read for itself); they are left out whatever the read said.
 */
export function schedulesToPlan(scheds, modes, byRecipe = {}, skipIds = []) {
  const items = scheduleItems(scheds, byRecipe);
  const skip = new Set((skipIds || []).filter(Boolean).map(String));
  return (scheds || []).filter((s, i) => !skip.has(String(s?.id)) && !(items[i] && modes && modes[items[i]] === TO_ORDER));
}

// -- the Batches queue and Needed today (BatchesSite) -------------------------------------------

/**
 * The made item of a batch in the queue: its own output item, else its recipe's (a batch planned from
 * a schedule row with no item of its own has none). recipes: [{ id, outputItemId }].
 */
export function queueItemOf(batch, recipes = []) {
  if (batch?.outputItemId) return String(batch.outputItemId);
  const rid = batch?.recipeId ? String(batch.recipeId) : '';
  const r = rid ? (recipes || []).find((x) => x && String(x.id) === rid) : null;
  return r?.outputItemId ? String(r.outputItemId) : null;
}

/** True when a batch in the queue cannot be completed here: its made item is Made to order at this site. */
export const queueBlocked = (batch, modes, recipes = []) => blockedByHow({ outputItemId: queueItemOf(batch, recipes) }, modes);

/**
 * "To make": a planned batch for today or a day ahead (a plan from a past day is not today's work: it
 * stays under All) whose made item can be made here. A made to order plan can never be completed here
 * (completePlannedBatch refuses it), so it is never counted as work to do; it stays under All with its
 * words. todayYmd is the venue's day.
 */
export function isToMake(batch, todayYmd, modes = {}, recipes = []) {
  if (!batch || batch.status !== 'PLANNED') return false;
  if (batch.plannedFor && todayYmd && batch.plannedFor < todayYmd) return false;
  return !queueBlocked(batch, modes, recipes);
}

/** The Needed today rows without the items made to order here: no batch can be logged for them. */
export function neededHere(rows, modes = {}) {
  return (rows || []).filter((n) => !(n?.item?.id && modes && modes[String(n.item.id)] === TO_ORDER));
}
