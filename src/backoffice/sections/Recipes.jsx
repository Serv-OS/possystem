/**
 * Recipes (Produce > Recipes): the router (multi site stock Drop 2, v5.11.93, contract 3.1).
 *
 *   scope not loaded yet   the Loading line
 *   scope could not be read RecipesSite: the older one site screen, so a kitchen is never left with nothing
 *   a recipe open          RecipePage (Details, Ingredients, Steps, Sites, Allergens and nutrition, Card,
 *                          Changes); 'new' is a new recipe, start says what it begins from
 *   otherwise              RecipeList: Dishes and Prep (one site in view), All recipes, Recipe missing
 *
 * 5.12.318 (the owner's rule, 16 Dec 2026): one set of screens for every company, one site or many.
 * The list's tab, search and place are kept here while a recipe is open, so Back lands where it was left.
 * Non editors see the screens read only; the database refuses their saves. No StockSiteGate: on All sites
 * the router shows the company view.
 */

import { useEffect, useState } from 'react';
import CompanyNotRead from '../components/CompanyNotRead';
import { useStockScope } from '../StockScope';
import RecipesSite from './produce/RecipesSite';
import RecipeList from './produce/RecipeList';
import RecipePage from './produce/RecipePage';

/**
 * Another screen asked for one recipe (an item's Used in tab, through go('recipes', { open })): it is
 * taken once and opened, so a later visit starts on the list.
 */
function OpenOnArrival({ take, onOpen }) {
  useEffect(() => { const o = take?.('recipes'); if (o?.recipeId) onOpen(o); }, [take, onOpen]);
  return <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div>;
}

export default function Recipes({ orgCtx = null, siteId = null } = {}) {
  const sc = useStockScope();
  const [open, setOpen] = useState(null); // { recipeId, tab, siteId, start } ('new' for a new recipe)
  const [kept, setKept] = useState(null); // the list as it was left
  if (!sc.ready) return <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div>;
  // 5.12.318: one set of screens for every company, one site or many. A company that could not be read says so;
  // the older screen is left only for demo mode, which has no company.
  if (sc.failed) return <CompanyNotRead />;
  if (!sc.company) return <RecipesSite siteId={siteId} />;
  if (!open && sc.peekOpen?.('recipes')?.recipeId) return <OpenOnArrival take={sc.takeOpen} onOpen={setOpen} />;
  if (open) return <RecipePage key={open.recipeId} recipeId={open.recipeId} startTab={open.tab || 'sites'} focusSiteId={open.siteId || null} start={open.start || null} orgCtx={orgCtx} onBack={() => setOpen(null)} onOpenRecipe={(recipeId, opts = {}) => setOpen({ recipeId, ...opts })} />;
  return <RecipeList orgCtx={orgCtx} kept={kept} onKeep={setKept} onOpen={(recipeId, opts = {}) => setOpen({ recipeId, ...opts })} />;
}
