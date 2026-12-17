/**
 * stock/siteItemReads.js (5.12.318): the small reads behind the Stock items list and item page that the
 * company reads (stock_items_page, stock_item_detail) do not carry. Reads only: every save goes through
 * stockApi. Each answers { data, error } and never throws.
 *
 *   fetchSiteItemFacts(locationId)          { kinds, areas? } by the site's own item id: bought or made
 *   fetchSiteItemRow(siteItemId, loc)       { storage_location, notes } of one item at one site: what was
 *                                           typed on the older one site screen lives on the site's row
 *   itemIdsBySupplierCode(orgId, words)     the items a supplier knows by that code (at most 100)
 *   recipesMaking(itemId)                   the company recipes that make an item, by name
 */
import { supabase, isMock } from '../supabase';
import { readAllPagesResult } from '../pagedRead.js';

const noDb = () => isMock || !supabase;
const ask = async (run, empty) => {
  if (noDb()) return { data: empty, error: null };
  try {
    const { data, error } = await run();
    return { data: error ? empty : (data ?? empty), error: error || null };
  } catch (e) { return { data: empty, error: e }; }
};

export async function fetchSiteItemFacts(locationId) {
  if (noDb() || !locationId) return { data: { kinds: {} }, error: null };
  const { data, error } = await readAllPagesResult('stock items', (first) => supabase.from('inventory_items')
    .select('id, kind', first ? { count: 'exact' } : undefined).eq('location_id', locationId).order('id'));
  const kinds = {};
  for (const r of data || []) kinds[r.id] = r.kind === 'MADE' ? 'MADE' : 'PURCHASED';
  return { data: { kinds }, error: error || null };
}

export const fetchSiteItemRow = (siteItemId, locationId) => (siteItemId && locationId
  ? ask(() => supabase.from('inventory_items').select('id, storage_location, notes').eq('location_id', locationId).eq('id', siteItemId).maybeSingle(), null)
  : Promise.resolve({ data: null, error: null }));

export async function itemIdsBySupplierCode(orgId, words) {
  const t = String(words || '').trim();
  if (!orgId || !t) return [];
  const like = `%${t.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  const r = await ask(() => supabase.from('stock_co_supplier_items').select('item_id').eq('org_id', orgId).is('archived_at', null).ilike('sku', like).limit(200), []);
  return [...new Set(r.data.map((x) => x.item_id).filter(Boolean))].slice(0, 100);
}

export const recipesMaking = (itemId) => (itemId
  ? ask(() => supabase.from('stock_co_recipes').select('id, name').eq('output_item_id', itemId).is('archived_at', null).order('name').limit(100), [])
  : Promise.resolve({ data: [], error: null }));
