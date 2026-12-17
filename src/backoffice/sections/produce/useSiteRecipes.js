// src/backoffice/sections/produce/useSiteRecipes.js
//
// 5.12.318: everything the recipe screens need from ONE site, read once and shared by the list (Dishes, Prep),
// the recipe page (the live cost, Sells as, This site) and a new recipe: the site's recipes, its costs, its
// menu with prices and tax, and which company item is which item there. What was read last is shown at once
// when the next screen opens, then read again, so going from the list to a recipe and back never waits.
// siteId null reads nothing (All sites in a many sites company: a menu and its costs belong to one site).

import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase, isMock } from '../../../lib/supabase';
import { readAllPagesResult } from '../../../lib/pagedRead';
import { fetchRecipes, buildCostingCtx } from '../../../lib/stock/recipes';
import { fetchCompanyItemMap } from '../../../lib/stock/transfers';
import { useSiteStockContext } from '../../../lib/stock/siteContext';
import { sellableMenuItems } from '../../../lib/stock/recipeMatch';
import { menuNetPrice, unitCostWords } from '../../../lib/stock/recipeLiveCost';
import { stockApi } from '../../../lib/stock/stockApi';

let last = null;   // the last site read: { siteId, recipes, ctx, links, gone }
const EMPTY = Object.freeze([]);
const NO_CTX = Object.freeze({ itemsById: {}, recipesByOutputItem: {} });

/** The items of the site that were archived: a made item is never picked from them. */
const readArchived = (siteId) => (isMock || !supabase ? Promise.resolve({ data: [], error: null })
  : readAllPagesResult('archived stock items', (first) => supabase.from('inventory_items')
    .select('id', first ? { count: 'exact' } : undefined).eq('location_id', siteId).not('archived_at', 'is', null).order('id')));

async function readSite(siteId) {
  const [recipes, ctx, links, gone] = await Promise.all([fetchRecipes(siteId), buildCostingCtx(siteId), fetchCompanyItemMap(siteId), readArchived(siteId)]);
  return { siteId, recipes: recipes.data || EMPTY, ctx, links: links.data, gone: new Set((gone.data || EMPTY).map((x) => x.id)), error: recipes.error || ctx.error || links.error || gone.error || null };
}

export default function useSiteRecipes(siteId) {
  const { menuItems, taxRates, loading: menuLoading } = useSiteStockContext(siteId);
  const [read, setRead] = useState(() => (last && last.siteId === siteId ? last : null));
  const [fresh, setFresh] = useState(null);   // the read this screen made itself: 'site|tick'
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  const key = `${siteId || ''}|${tick}`;
  useEffect(() => {
    if (!siteId) return undefined;
    let live = true;
    readSite(siteId).catch((e) => ({ siteId, error: e })).then((r) => {
      if (!live) return;
      setFresh(key);
      setError(r.error || null);
      if (r.error) return;   // a read that failed never empties the lists: every dish would show no recipe
      last = r;
      setRead(r);
    });
    return () => { live = false; };
  }, [siteId, key]);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  const mine = read && read.siteId === siteId ? read : null;

  return useMemo(() => {
    const recipes = mine?.recipes || EMPTY;
    const ctx = mine?.ctx || NO_CTX;
    const toSite = mine?.links.toSite || {};
    const toCompany = mine?.links.toCompany || {};
    const menuById = new Map((siteId ? menuItems : EMPTY).map((m) => [String(m.id), m]));
    const recipeOf = new Map();
    for (const r of recipes) if (r.menuItemId && !r.archivedAt) recipeOf.set(String(r.menuItemId), r);
    // a size is sold, its parent never is; a sub item is sold by its modifier group
    const products = siteId ? sellableMenuItems(menuItems).map((p) => ({ ...p, recipe: recipeOf.get(p.id) || null })) : EMPTY;
    return {
      siteId: siteId || null,
      ready: !!mine && !menuLoading,
      fresh: fresh === key,
      error,
      reload,
      recipes,
      ctx,
      products,
      // linking a product that has a recipe would take it off that recipe, so only the free ones are offered
      free: products.filter((p) => !p.recipe),
      siteItemOf: (companyId) => toSite[companyId] || null,
      companyItemOf: (siteItemId) => toCompany[siteItemId] || null,
      itemOf: (companyId) => ctx.itemsById[toSite[companyId]] || null,
      made: Object.values(ctx.itemsById).filter((it) => it.kind === 'MADE' && toCompany[it.id] && !mine.gone.has(it.id))
        .map((it) => ({ id: toCompany[it.id], name: it.name, base_unit: it.baseUnit, hint: it.baseUnit })).sort((a, b) => a.name.localeCompare(b.name)),
      grossOf: (menuItemId) => { const m = menuById.get(String(menuItemId ?? '')); return m?.pricing?.base ?? m?.price ?? null; },
      netOf: (menuItemId) => menuNetPrice(menuById.get(String(menuItemId ?? '')), menuById, taxRates),
    };
  }, [mine, menuItems, taxRates, menuLoading, siteId, fresh, key, error, reload]);
}

/** The ingredient search of the lines editor: the company's items, each with what it costs at the site. */
export function useItemPicker(orgId, site = null, currency = null) {
  const itemOf = site?.itemOf;
  return useMemo(() => ({
    search: async (text) => {
      const r = await stockApi.itemsPage({ orgId, sites: null, search: text || null, filters: null, after: null, limit: 50 });
      return (r.data?.rows || []).map((row) => {
        const here = itemOf?.(row.id);
        const cost = here?.currentCost != null ? unitCostWords(here.currentCost, here.baseUnit, currency) : (row.base_unit || '');
        return { ...row, name: row.name + (row.name_suffix ? ` ${row.name_suffix}` : ''), hint: here?.kind === 'MADE' ? `made here · ${cost}` : cost };
      });
    },
    detail: (itemId) => stockApi.itemDetail(itemId),
  }), [orgId, itemOf, currency]);
}
