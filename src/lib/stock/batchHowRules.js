/**
 * Batches and how the site gets the made item (Produce > Batches, and the Manager app's prep tick).
 *
 * Each site says how it gets each made item: Bought in ('bought'), Made here ('batches') or Made to
 * order ('to_order'); the value is supply_mode on the item's site row (stock_co_item_sites). With Made
 * to order a sale takes the raw ingredients off (drainer rule D2) and no stock of the made item should
 * exist, so a batch logged there would take the ingredients off a second time and add stock that no
 * sale ever takes off. No batch of a made to order item is ever logged at that site.
 *
 * WHERE THE GUARD IS (gap C): a batch is written by three paths, all in lib/stock/production.js:
 *   produceBatch            New batch on the Batches screen, and the Manager app tick with no plan
 *   completePlannedBatch    Complete... on a planned batch, and the Manager app tick of a planned cook
 *   ensureTodaysPlannedBatches  the daily plan from the prep schedule
 * The first two refuse a made to order item in words (madeToOrderWords) before anything is written;
 * the third plans no batch for it. The Manager app keeps the cook's log and shows those words
 * ("Logged, but stock was NOT updated: ..."). The screen adds its own line and greys the button, so
 * a kitchen is told before it presses anything.
 *
 * A failed read of how the site gets an item never stops a kitchen logging a batch (the batch goes
 * through as before). The guard reads data only, so it is the same for a company with one site and
 * a company with many: an item is refused only where its site row says Made to order. A one site
 * company's made items are Made here (stock_co__sync_site); it has no row, or a 'batches' row, so it
 * is never refused unless it chose Made to order (a recipe import with How).
 */

export const TO_ORDER = 'to_order';
export const BOUGHT = 'bought';
/** The code on the error a batch path gives back for a made to order item. */
export const MADE_TO_ORDER = 'MADE_TO_ORDER';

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
      ? 'To log batches here, set it to Made here: pick All sites at the top of this page, or use the Sites tab of its recipe.'
      : `To log batches here, ask ${cleanName(who?.editors) || 'head office'} to set it to Made here.`;
    return { tone: 'warn', words: `${name} is made to order at this site, so a sale takes the ingredients and no stock of it is kept. ${change}` };
  }
  if (how === BOUGHT) {
    return { tone: 'info', words: `${name} is bought in at this site. You can still log a batch.` };
  }
  return null;
}

/** What the recipe list shows beside a made to order recipe. */
export const TO_ORDER_TAG = ' (made to order)';
/** What a planned batch of a made to order item shows in the queue, in place of Complete. */
export const TO_ORDER_QUEUE = 'Made to order here: no batch';

/** The made item of each schedule row: its own output_item_id, else its recipe's (byRecipe: recipe id to item id). */
export function scheduleItems(scheds, byRecipe = {}) {
  return (scheds || []).map((s) => (s?.output_item_id ? String(s.output_item_id) : (s?.recipe_id && byRecipe[s.recipe_id] ? String(byRecipe[s.recipe_id]) : null)));
}

/** The schedule rows to plan a batch for today: every row whose made item is not Made to order here. */
export function schedulesToPlan(scheds, modes, byRecipe = {}) {
  const items = scheduleItems(scheds, byRecipe);
  return (scheds || []).filter((s, i) => !(items[i] && modes && modes[items[i]] === TO_ORDER));
}
