/**
 * New batch and how the site gets the made item (Produce > Batches, a site of a multi site company).
 *
 * Each site says how it gets each made item: Bought in ('bought'), Made here ('batches') or Made to
 * order ('to_order'); the value is supply_mode on the item's site row (stock_co_item_sites). With Made
 * to order a sale takes the raw ingredients off and no stock of the made item should exist, so a batch
 * logged there would add stock that no sale ever takes off. New batch therefore refuses it and says why.
 * Bought in is allowed (a site may still make the odd batch) with one short line.
 *
 * There is no server guard on purpose: a batch is written by three paths (this screen, a planned batch
 * completed here, the Manager app's prep tick) straight into production_batches and the stock ledger,
 * and a trigger there could stop a kitchen mid service. The screen is the guard.
 *
 * A one site company is never guarded: it has no How choice on screen to change it back, and its made
 * items are set to 'batches' by the database when they are made (stock_co__sync_site, kind MADE).
 * The router only gives the guard to a site of a multi site company.
 */

export const TO_ORDER = 'to_order';
export const BOUGHT = 'bought';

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

/** The one line under the recipe box: { tone, words } or null when there is nothing to say. */
export function howNote(recipe, modes, itemName = '') {
  const how = howOf(recipe, modes);
  const name = String(itemName || recipe?.name || 'This item').trim();
  if (how === TO_ORDER) {
    return { tone: 'warn', words: `${name} is made to order at this site, so a sale takes the ingredients and no stock of it is kept. To log batches, change it to Made here on Batch and prep.` };
  }
  if (how === BOUGHT) {
    return { tone: 'info', words: `${name} is bought in at this site. You can still log a batch.` };
  }
  return null;
}

/** What the recipe list shows beside a made to order recipe. */
export const TO_ORDER_TAG = ' (made to order)';
