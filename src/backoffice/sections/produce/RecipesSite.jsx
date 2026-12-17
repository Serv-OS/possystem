/**
 * RecipesSite: the one site Recipes screen (Produce, Recipes), today's src/backoffice/sections/
 * Recipes.jsx moved here whole in multi site stock Drop 2 (v5.11.93). A one site company (Wing Fest
 * Birmingham is the check) sees exactly this screen; Recipes.jsx is now the router that sends it here
 * and sends a multi site company to the company recipe screens.
 *
 * 5.12.304 (owner's rule, 14 Dec 2026: no feature only for many sites): a third mode, Recipe missing, a
 * Shelf life (days) box on a prep or batch recipe, a Usable % box on every line, and under a saved recipe the
 * company recipe tools (OneSiteRecipeTools: Options, Make sizes, Clone, Recipe card, Changes) plus Swap an
 * ingredient in the header. Dish recipes with no POS product yet (a copy, a size) are listed under the dishes.
 * After a tool changes saved recipes (Swap, Make sizes, Clone, Save) the screen reloads the open recipe from the
 * database (keepOpen), so a Save never writes back lines older than the database. The newest reload wins.
 * The Portions box waits, read only, until the database divides a sale by it (usePortionsRule, 20270129a).
 * The tools read the recipe's company record by the site recipe's own id; a saved recipe with none yet is
 * joined to its company once (stock_recipe_join_company, 20270129c), and its Save does the same
 * (runRecipeSave). Recipe missing and Swap work in the scope's company. When the scope could not be read
 * (its 6 s limit, an error) the screen asks stock_site_scope again for its site, and the company tools show
 * only when that says a one site company (oneSiteToolsCompany): a failed scope never gives a wider view.
 * oneSiteCompanyRecord.test.js proves both.
 * A Save is checked against the site recipe's version, which a Swap moves from 20270129d; when the read of
 * the recipes fails the lists stay, changes and saving wait (every box is read only, so Try again never
 * throws away typing) and an open recipe a tool just changed is closed (afterRecipesRead), so a Save never
 * writes back lines older than the database. A Save refused as 'saved this first' reads the recipe again.
 * Swap first joins each recipe with no company record (joinBeforeSwap) and names any it could not.
 *
 * Two modes:
 *   Dishes: a list of your till menu products (search), each badged "recipe" or "no recipe". Click a
 *     product to build or edit its recipe; cost and GP show live against its menu price.
 *   Prep: sub recipes that produce a made here stock item (cost divided by yield).
 *
 * Ingredient lines accept the component's own units (Keg, Bottle, 175ml glass) AND same dimension
 * standard units (ml, cl, l, pt), so a half pint is "0.5 pt" or "284 ml". Costing is the pure engine
 * (costing.js + uom.js).
 *
 * The only new piece for one site companies (map 4.5): RecipeFactsLine under the ingredient lines,
 * the read only allergen line and the Checked button. src/lib/stock/oneSiteIdentityRecipes.test.js
 * proves the rest is main's text byte for byte (sha256 from the first import line).
 */

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useStore } from '../../../store';
import { getActiveLocationSync, getLocationId } from '../../../lib/supabase';
import { money, currencySymbol } from '../../../lib/currency';
import { useSiteMoney } from '../stock/useSiteCurrency';
import { UNITS, DIMENSIONS } from '../../../lib/stock/units';
import { foodCostPct, gpAmount, gpPct, RECIPE_ORDER_TYPES, ORDER_TYPE_LABELS, lineAppliesToOrderType } from '../../../lib/stock/costing';
import { unitOptions } from '../../../lib/stock/uom';
import { fetchInventoryItems } from '../../../lib/stock/data';
import {
  fetchRecipes, saveRecipeWithLines, setRecipeArchived, buildCostingCtx, costRecipeWith,
} from '../../../lib/stock/recipes';
import { resolveTaxRate, netOf } from '../../../lib/tax';
import { reportSave } from '../../../lib/saveHealth';
import { PageHeader } from '../reports/reportKit';
import { useSiteStockContext } from '../../../lib/stock/siteContext';
import { useStockScope } from '../../StockScope';
import LockLine from '../stock/LockLine';
import RecipeFactsLine from './RecipeFactsLine';
import OneSiteRecipeTools from './OneSiteRecipeTools';
import RecipeMissing from './RecipeMissing';
import SwapIngredientModal from './SwapIngredientModal';
import { stockApi } from '../../../lib/stock/stockApi';
import { dropStepsDraft } from '../../../lib/stepsDraft';
import { Btn, Notice, useConfirm } from '../stock/stockUi';
import {
  shelfLifeInput, costingDraft, unusablePctLine, draftIsSaved, unlinkedDishes, linkableProducts, portionsShown, portionsInput, siteLineCost,
  keepOpen, holdsUnsavedChanges, SWAP_WAITS, allPortionsLabel, detailKeyOf, readRecipeTools, oneSiteToolsCompany, afterRecipesRead,
  RECIPES_NOT_READ, madeItemSharedWords, sellsAsHint, joinBeforeSwap, swapJoinWords, savedFirstWords, COST_UNREADABLE, yieldUnitForMade,
} from '../../../lib/stock/oneSiteRecipeTools';
import { PORTIONS_WAIT_WORDS } from '../../../lib/stock/portionsRule';
import usePortionsRule from './usePortionsRule';
import { Icon } from '../../../components/ServOSIcons';
import { activeText, activeWord, activeUsWords } from '../../../lib/venueWords.js';   // 5.12.314: UK and US words

const UNIT_OPTS = Object.entries(UNITS).map(([code, u]) => ({ code, ...u }));
const DIM_ORDER = [DIMENSIONS.COUNT, DIMENSIONS.WEIGHT, DIMENSIONS.VOLUME];
const field = { width: '100%', background: 'var(--bg2)', color: 'var(--t1)', border: '1px solid var(--bdr)', borderRadius: 6, padding: '8px 10px', fontSize:16, outline: 'none', boxSizing: 'border-box' };
const lbl = { display: 'block', fontSize:15, fontWeight: 700, color: 'var(--t3)', marginBottom: 5 };
// Order-type selector card styles (per-order-type recipe editing).
const otCard = (active) => ({ textAlign: 'left', minWidth: 116, padding: '7px 12px', borderRadius: 9, cursor: 'pointer', background: active ? 'var(--bg2)' : 'var(--bg1)', border: '1px solid ' + (active ? 'var(--acc)' : 'var(--bdr)'), boxShadow: active ? '0 0 0 1px var(--acc) inset' : 'none' });
const otCardTop = { fontSize:15, fontWeight: 700, color: 'var(--t1)' };
const otCardSub = { fontSize:15, marginTop: 2, color: 'var(--t3)' };
// 5.12.57: cur is the site's currency (the screen's own site, not the signed in venue's).
const fmtCost = (v, cur = null) => (v == null || !Number.isFinite(Number(v)) ? '—' : currencySymbol(cur) + Number(v).toFixed(4).replace(/0+$/, '').replace(/\.$/, ''));
// Standard units in the same dimension as an item's base unit (so a litre item also offers ml/cl/pt).
const sameDimGlobals = (baseUnit) => { const dim = UNITS[baseUnit]?.dimension; return UNIT_OPTS.filter(u => u.dimension === dim).map(u => u.code); };

function UnitSelect({ value, onChange, width = 110, disabled = false }) {
  return (
    <select value={value || ''} onChange={e => onChange(e.target.value)} disabled={disabled} style={{ ...field, width, ...(disabled ? { opacity: 0.55 } : {}) }}>
      {DIM_ORDER.map(dim => (
        <optgroup key={dim} label={dim[0] + dim.slice(1).toLowerCase()}>
          {UNIT_OPTS.filter(u => u.dimension === dim).map(u => <option key={u.code} value={u.code}>{u.code}</option>)}
        </optgroup>
      ))}
    </select>
  );
}

// v5.11.89 (multi site stock Drop 1): siteId is the picker's site (always the signed in venue for a one
// site company, which sees exactly today's screen). Another site's menu and tax rates are its own
// (siteContext.js), so a recipe is linked to a product that sells THERE. In a multi site company a
// login without company rights in Produce sees the recipe read only under the lock line: the
// database refuses those saves from Drop 1 (map 5.1), so no control looks editable.
export default function RecipesSite({ siteId = null } = {}) {
  const showToast = useStore(s => s.showToast);
  const { menuItems, taxRates } = useSiteStockContext(siteId);
  // 5.12.57: this site's money (its own currency, not the signed in venue's), in place of the import.
  const { money, code: cur } = useSiteMoney(siteId);
  const sc = useStockScope();
  const locked = sc.multi && !sc.canEditCompany('produce');
  const [locId, setLocId] = useState(siteId || getActiveLocationSync());
  const [recipes, setRecipes] = useState([]);
  const [items, setItems] = useState([]);
  const [ctx, setCtx] = useState({ itemsById: {}, recipesByOutputItem: {} });
  const [loading, setLoading] = useState(true);
  const [mode, setMode] = useState('dishes');     // 'dishes' | 'prep'
  const [search, setSearch] = useState('');
  const [selectedKey, setSelectedKey] = useState(null);  // dishes: menuItemId · prep: recipeId
  const [draft, setDraft] = useState(null);
  const [saving, setSaving] = useState(false);
  // Which order type the dish editor is showing/editing. 'all' = the shared base recipe (every
  // line); a specific type = base lines + that type's own lines (e.g. its takeaway cup). MENU only.
  const [otView, setOtView] = useState('all');
  // 5.12.304: the company read of the open recipe (its tools and Shelf life), and the Swap dialog.
  // The read asks by the site recipe's own id (detailKeyOf): the database finds its company record
  // through its link at this site. A saved recipe with no company record yet (made while the venue was
  // in no company, or before the company records at a company with no stock that day) is joined to its
  // company once (stock_recipe_join_company, 20270129c) and read again; until then the tools say why.
  const [loaded, setLoaded] = useState({ id: null, data: null, failed: false, why: null });
  const [detailTick, setDetailTick] = useState(0);
  const [swapOpen, setSwapOpen] = useState(false);
  // 5.12.317: steps typed and not saved are never lost without asking
  const [confirm, confirmDialog] = useConfirm();
  const stepsDirty = useRef(false);
  const onStepsDirty = useCallback((v) => { stepsDirty.current = v; }, []);
  const leave = async (go) => {
    if (stepsDirty.current && !(await confirm({ title: 'Leave without saving the steps?', words: 'The steps you changed are not saved yet.', yes: 'Leave', no: 'Stay here', danger: true }))) return;
    if (stepsDirty.current && detail?.recipe?.id) dropStepsDraft(detail.recipe.id);
    go();
  };
  const joins = useRef(new Map());   // site recipe id -> its one join's answer (readRecipeTools)
  // 5.12.304 (review): the company the tools work in, and whether they show. The scope's company; when the
  // scope was not read (its 6 s limit or an error leaves a one site scope with no company), stock_site_scope
  // asked again for this site, and the tools show only when it says a one site company. A many site company
  // (a site manager there would only be refused) or a second failure: no company tools, today's screen.
  const [scopeCheck, setScopeCheck] = useState({ loc: null, answer: null });
  useEffect(() => {
    if (!sc.failed || !locId) return undefined;
    let live = true;
    stockApi.siteScope(locId).then((r) => { if (live) setScopeCheck({ loc: locId, answer: r }); });
    return () => { live = false; };
  }, [sc.failed, locId]);
  const company = oneSiteToolsCompany({ scope: sc, check: scopeCheck.loc === locId ? scopeCheck.answer : null, siteId: locId });
  const orgId = company.orgId;
  const toolsOn = company.tools === 'ready';
  const detailKey = toolsOn ? detailKeyOf(draft) : null;
  const mine = detailKey && loaded.id === detailKey ? loaded : null;
  const detail = mine && !mine.failed ? mine.data : null;
  const detailState = !detailKey ? 'idle' : !mine ? 'loading' : mine.failed ? 'error' : 'ready';
  // the Shelf life the company record holds (text; null until it is read), and what the box shows
  const detailShelf = detail?.recipe && detailState === 'ready' ? String(detail.recipe.shelf_life_days ?? '') : null;
  const shelfShown = draft && draft.recipeType !== 'MENU' ? (draft.shelfLifeDays !== undefined ? draft.shelfLifeDays : (draft.id ? detailShelf : '')) : null;
  useEffect(() => {
    if (!detailKey) return undefined;
    let live = true;
    readRecipeTools(stockApi, detailKey, { joins: joins.current })
      .then((res) => { if (live) setLoaded((was) => (res.failed && was.id === detailKey && was.data && !was.failed ? was   // a read that failed keeps the last good one: the steps on screen stay
        : { id: detailKey, data: res.data, failed: res.failed, why: res.why })); });
    return () => { live = false; };
  }, [detailKey, detailTick]);
  // the tools' state under a saved recipe: the company read's, or waiting for the scope check, or not shown
  const toolsState = toolsOn ? detailState : company.tools === 'checking' ? 'loading' : 'error';

  // 5.12.304: the newest reload wins. Two reloads at once (a tool's own, then the one that opens a copy)
  // answer in any order; an older answer never lands over a newer one.
  // 5.12.304 (review): a read of the recipes that failed keeps the lists as they were (never an empty list,
  // which shows every dish with no recipe), makes saving wait until a read works (readFailed), and closes
  // an open recipe a tool or a Save just changed (afterRecipesRead): it may hold lines older than the
  // database, and a Save of those would put a swapped ingredient back.
  const [readFailed, setReadFailed] = useState(false);
  // 5.12.304 (review): while the read failed, every box of the open recipe is read only as well as Save
  // (frozen), so Try again, which puts the saved recipe back on screen, never throws away what was typed.
  const [stepsSaving, setStepsSaving] = useState(false);   // 5.12.317: the recipe is read again after its steps save: nothing typed is lost under it
  const frozen = locked || readFailed || stepsSaving;
  const reloadSeq = useRef(0);
  const reload = useCallback(async (keep) => {
    const seq = ++reloadSeq.current;
    const loc = locId || getActiveLocationSync() || await getLocationId().catch(() => null);
    if (loc && loc !== locId) setLocId(loc);
    const [{ data: recs, error: recsError }, { data: its }, c] = await Promise.all([fetchRecipes(loc), fetchInventoryItems(loc), buildCostingCtx(loc)]);
    if (seq !== reloadSeq.current) return;
    const after = afterRecipesRead({ keep, failed: !!recsError });
    setReadFailed(after.saveWaits);
    if (recsError) {
      setLoading(false);
      if (after.closeDraft && !stepsDirty.current) { setDraft(null); setSelectedKey(null); }
      showToast?.(after.toast, 'error');
      return;
    }
    setRecipes(recs || []); setItems(its || []); setCtx(c); setLoading(false);
    if (keep?.menuItemId) { const r = (recs || []).find(x => String(x.menuItemId) === String(keep.menuItemId)); if (r) { setDraft(structuredClone(r)); setSelectedKey(String(keep.menuItemId)); } }
    else if (keep?.recipeId) { const r = (recs || []).find(x => x.id === keep.recipeId); if (r) { setDraft(structuredClone(r)); setSelectedKey(keep.recipeId); } }
    else if (keep?.companyRef) {
      // 5.12.304: a copy made by Clone (the company id comes back): open it
      const r = (recs || []).find(x => x.companyRef === keep.companyRef);
      if (r) { setMode(r.recipeType === 'MENU' ? 'dishes' : 'prep'); setDraft(structuredClone(r)); setSelectedKey(r.menuItemId ? String(r.menuItemId) : r.id); }
    }
    setDetailTick(t => t + 1);
  }, [locId, showToast]);
  useEffect(() => { reload(); /* eslint-disable-next-line */ }, []);

  // menu-item display helpers (parent-qualified names; hide variant containers + sub-items)
  const menuMeta = useMemo(() => {
    const byId = {}; menuItems.forEach(m => { byId[String(m.id)] = m; });
    const parents = new Set(menuItems.filter(m => m.parentId).map(m => String(m.parentId)));
    const label = (m) => { if (!m?.parentId) return m?.name || ''; const p = byId[String(m.parentId)]; if (!p) return m.name || ''; const n = (m.name || '').trim(); return n.toLowerCase().startsWith((p.name || '').toLowerCase()) ? n : `${p.name} ${n}`.trim(); };
    return { byId, parents, label };
  }, [menuItems]);
  const recipeByMenuId = useMemo(() => { const m = {}; recipes.forEach(r => { if (r.recipeType === 'MENU' && r.menuItemId) m[String(r.menuItemId)] = r; }); return m; }, [recipes]);

  const dishProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return menuItems
      // v5.5.936: sub-items ARE sellable — they are what modifier groups sell (the
      // brioche bun on a cheeseburger). Excluding them here made it impossible to build
      // a recipe for one, which is why chosen options could never deplete stock.
      // Variant PARENTS stay excluded: a parent is never sold, its children are.
      .filter(m => !m.archived && !menuMeta.parents.has(String(m.id)))
      .map(m => ({ m, label: menuMeta.label(m), recipe: recipeByMenuId[String(m.id)] || null }))
      .filter(x => !q || x.label.toLowerCase().includes(q))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [menuItems, menuMeta, recipeByMenuId, search]);

  const prepRecipes = useMemo(() => {
    const q = search.trim().toLowerCase();
    return recipes.filter(r => r.recipeType !== 'MENU').filter(r => !q || (r.name || '').toLowerCase().includes(q));
  }, [recipes, search]);

  // 5.12.304: dish recipes with no POS product yet (a copy or a size starts here), and the POS products
  // that have no recipe (the ones a copy or an unlinked recipe may be sold as)
  const unlinked = useMemo(() => {
    const q = search.trim().toLowerCase();
    return unlinkedDishes(recipes).filter(r => !q || (r.name || '').toLowerCase().includes(q));
  }, [recipes, search]);
  const freeProducts = useMemo(() => linkableProducts(menuItems
    .filter(m => !m.archived && !menuMeta.parents.has(String(m.id)))
    .map(m => ({ m, label: menuMeta.label(m), recipe: recipeByMenuId[String(m.id)] || null }))
    .sort((a, b) => a.label.localeCompare(b.label))), [menuItems, menuMeta, recipeByMenuId]);
  const madeItems = useMemo(() => items.filter(i => i.kind === 'MADE' && !i.archivedAt), [items]);
  const itemName = useCallback((id) => items.find(i => i.id === id)?.name || '—', [items]);
  // a made item's name for words, '' when it is not known (never the list's dash)
  const madeNameOf = useCallback((id) => items.find(i => i.id === id)?.name || '', [items]);
  const sharedMade = useMemo(() => madeItemSharedWords(draft, recipes, madeNameOf), [draft, recipes, madeNameOf]);

  // 5.12.304: a blank Usable % reads as 100 and a blank Portions box as 1 while a person types, so the
  // live cost never throws. Plate cost and GP are on 1 portion: the recipe total over the portions, once
  // the database divides a sale by them (yieldLive); before that a sale takes the whole recipe.
  const yieldLive = usePortionsRule();
  const costDraft = useMemo(() => costingDraft(draft, yieldLive), [draft, yieldLive]);
  const cost = useMemo(() => (costDraft ? costRecipeWith(costDraft, ctx) : null), [costDraft, ctx]);
  // Per-order-type cost for a dish (so the bar can show GP for each type and the metrics follow the
  // selected view). Lines tagged for other types are excluded; untagged lines count for all.
  const costByType = useMemo(() => {
    const out = {};
    if (costDraft && costDraft.recipeType === 'MENU') for (const ot of RECIPE_ORDER_TYPES) out[ot] = costRecipeWith(costDraft, ctx, ot);
    return out;
  }, [costDraft, ctx]);
  // ex-VAT net of a menu item's selling price — GP must be on the net, not the
  // VAT-inclusive shelf price. Variants inherit their parent's tax rate.
  const netSellPrice = useCallback((mi) => {
    if (!mi) return null;
    const gross = mi?.pricing?.base ?? mi?.price ?? null;
    if (gross == null) return null;
    let taxRateId = mi.taxRateId ?? mi.tax_rate_id ?? null;
    let taxOverrides = mi.taxOverrides ?? mi.tax_overrides ?? {};
    if (!taxRateId && mi.parentId) {
      const p = menuMeta.byId[String(mi.parentId)];
      if (p) { taxRateId = p.taxRateId ?? p.tax_rate_id ?? null; if (!Object.keys(taxOverrides).length) taxOverrides = p.taxOverrides ?? p.tax_overrides ?? {}; }
    }
    return netOf(gross, resolveTaxRate({ taxRateId, taxOverrides }, taxRates, 'dine-in'));
  }, [taxRates, menuMeta]);
  const menuItemForDraft = (draft && draft.recipeType === 'MENU' && draft.menuItemId) ? menuMeta.byId[String(draft.menuItemId)] : null;
  const menuPrice = menuItemForDraft ? (menuItemForDraft?.pricing?.base ?? menuItemForDraft?.price ?? null) : null;     // gross (shelf) price
  const menuPriceNet = useMemo(() => netSellPrice(menuItemForDraft), [menuItemForDraft, netSellPrice]);                 // ex-VAT, GP basis

  const selectDish = (x) => leave(() => {
    setOtView('all');
    setSelectedKey(String(x.m.id));
    setDraft(x.recipe ? structuredClone(x.recipe)
      : { recipeType: 'MENU', menuItemId: String(x.m.id), name: x.label, portion: 1, yieldQty: 1, yieldUnit: 'each', wastagePct: 0, gpTargetPct: '', method: '', lines: [] });
  });
  const selectUnlinked = (r) => leave(() => { setOtView('all'); setSelectedKey(r.id); setDraft(structuredClone(r)); });
  const selectPrep = (r) => leave(() => { setOtView('all'); setSelectedKey(r.id); setDraft(structuredClone(r)); });
  const newPrep = () => leave(() => { setOtView('all'); setSelectedKey(null); setDraft({ recipeType: 'PREP', name: '', outputItemId: null, yieldQty: 1, yieldUnit: 'each', wastagePct: 0, shelfLifeDays: '', method: '', lines: [] }); });

  const upd = (k, v) => setDraft(d => ({ ...d, [k]: v }));
  // New lines added while viewing a specific order type are scoped to that type (e.g. add the cup
  // in the "Takeaway" view → it applies to takeaway only; widen it later via the line's chip).
  const addLine = (invItem) => setDraft(d => ({ ...d, lines: [...d.lines, { componentItemId: invItem.id, qty: 1, unit: invItem.baseUnit, usablePct: 100, orderTypes: (d.recipeType === 'MENU' && otView !== 'all') ? [otView] : null }] }));
  const updLine = (i, k, v) => setDraft(d => ({ ...d, lines: d.lines.map((l, j) => j === i ? { ...l, [k]: v } : l) }));
  const rmLine = (i) => setDraft(d => ({ ...d, lines: d.lines.filter((_, j) => j !== i) }));

  const save = async () => {
    if (locked || readFailed) return;
    // 5.12.304: a prep or batch (a copy, a size) is saved only with the made item it produces
    if (draft.recipeType !== 'MENU' && !draft.outputItemId) { showToast?.(`Choose the made item this ${draft.recipeType === 'BATCH' ? 'batch' : 'prep'} produces, then save.`, 'error'); return; }
    if (!draft.name?.trim()) upd('name', draft.recipeType === 'MENU' ? 'Dish' : 'Prep');
    // 5.12.304: Shelf life (days) and Usable % are checked here, in words, before anything is sent
    if (draft.recipeType !== 'MENU' && draft.shelfLifeDays !== undefined) { const sl = shelfLifeInput(draft.shelfLifeDays); if (sl.error) { showToast?.(sl.error, 'error'); return; } }
    if (draft.recipeType === 'MENU') { const pr = portionsInput(portionsShown(draft)); if (pr.error) { showToast?.(pr.error, 'error'); return; } }
    const badUsable = unusablePctLine(draft);
    if (badUsable) { showToast?.(`${badUsable.error} Check the ${itemName(draft.lines[badUsable.index]?.componentItemId)} line.`, 'error'); return; }
    setSaving(true);
    // v5.11.84 (multi site stock Drop 0, plan 4.5): the recipe, its lines and the menu product link
    // in ONE call (saveRecipeWithLines, stock_save_recipe), which also re costs a made item. It saves
    // all of it or none of it, so a saved recipe is never reported as "Ingredients NOT saved".
    const res = await saveRecipeWithLines({ ...draft, name: draft.name?.trim() || (draft.recipeType === 'MENU' ? menuMeta.label(menuMeta.byId[String(draft.menuItemId)] || {}) : 'Prep') }, locId, { section: 'produce' });
    const { data, error } = res.stage === 'recipe' ? { data: null, error: res.error } : { data: res.data, error: null };
    reportSave('recipe', error);
    if (error) {
      setSaving(false);
      // 5.12.304 (review): someone saved this recipe first (a Swap on another screen moves its version,
      // 20270129d). Read the saved recipe again, so the screen shows it with its new version and the next
      // Save works, in place of being refused the same way each time.
      if (res.conflict || error.code === 'conflict') { showToast?.(savedFirstWords(error), 'error'); await reload(keepOpen(draft)); return; }
      showToast?.('Save failed: ' + error.message, 'error'); return;
    }
    const rid = data?.id || draft.id;
    // The ingredients ARE the recipe — "Recipe saved" over a rejected line write is
    // how a dish ends up costed at zero.
    const lineErr = res.stage === 'lines' ? res.error : null;
    reportSave('recipe ingredients', lineErr);
    if (lineErr) { setSaving(false); showToast?.('Ingredients NOT saved, the recipe is incomplete', 'error'); return; }
    if (draft.recipeType === 'MENU' && draft.menuItemId) {
      const linkErr = res.stage === 'link' ? res.error : null;
      reportSave('recipe → menu item link', linkErr);
      if (linkErr) { setSaving(false); showToast?.('Saved, but NOT linked to the menu product, cost & GP won’t show', 'error'); return; }
    }
    // v5.11.65: ANY recipe that produces a made item re costs it. Only PREP did, so editing a
    // BATCH recipe (Soup of the Day, Cold Brew) left the item and every dish using it on the old
    // cost; and a roll up that failed was never said.
    let costNote = '';
    if (draft.outputItemId) {
      const rc = { ok: res.costOk !== false };
      if (!rc?.ok) costNote = '. The item cost was NOT recalculated: check every ingredient has a price and a unit it understands';
    }
    setSaving(false); showToast?.(`Recipe saved${costNote}`, costNote ? 'warning' : 'success');
    await reload(keepOpen({ ...draft, id: rid }));
  };
  // 5.12.304: Swap an ingredient changes saved recipes. While the open recipe holds changes that are not
  // saved it waits (a reload after the swap would lose them, a Save before it would undo the swap).
  // 5.12.304 (review): Swap changes company records only, so first each recipe here with no company record
  // yet is joined to its company (joinBeforeSwap, the same joins the tools use). One that cannot be joined is
  // named at the top of the dialog (swapJoinWords), so the count after Apply is never read as every recipe.
  const [swapNotice, setSwapNotice] = useState(null);
  const [swapJoining, setSwapJoining] = useState(false);
  const openSwap = async () => {
    if (holdsUnsavedChanges(draft, recipes.find(x => x.id === draft?.id), detailShelf)) { showToast?.(SWAP_WAITS, 'warning'); return; }
    if (swapJoining) return;
    let notice = null;
    if (recipes.some(r => r && r.id && !r.companyRef && !r.archivedAt)) {
      setSwapJoining(true);
      const ans = await joinBeforeSwap(stockApi, recipes, { joins: joins.current });
      setSwapJoining(false);
      notice = swapJoinWords(ans);
      if (ans.made > 0) await reload(keepOpen(draft));
    }
    setSwapNotice(notice);
    setSwapOpen(true);
  };
  const archive = async () => {
    if (!draft?.id || locked) return;
    if (!confirm('Remove this recipe?')) return;
    const { error } = await setRecipeArchived(draft.id, true, locId, { section: 'produce', version: draft.rowVersion });
    reportSave('recipe archive', error);
    // Don't clear the editor on a refused archive — the recipe is still costing dishes.
    if (error) { showToast?.('Recipe NOT removed', 'error'); return; }
    showToast?.('Recipe removed', 'info'); setDraft(null); setSelectedKey(null); await reload();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0, background: 'var(--bg0)' }}>
      <div style={{ flexShrink: 0, padding: '28px 32px 0' }}>
        <PageHeader title="Recipes" subtitle="Build dish and prep recipes from your stock items. Plate cost and GP update live against the menu price.">
          {orgId && !locked && <Btn kind="soft" onClick={openSwap} disabled={swapJoining}>{swapJoining ? 'Getting recipes ready…' : 'Swap an ingredient'}</Btn>}
        </PageHeader>
        {locked && <div style={{ marginBottom: 14 }}><LockLine entity={draft?.id ? 'recipe' : null} id={draft?.id || null} recordName={draft?.name || ''} /></div>}
        {readFailed && <div style={{ marginBottom: 14 }}><Notice tone="bad" actions={[{ label: 'Try again', onClick: () => reload(keepOpen(draft)) }]}>{RECIPES_NOT_READ}</Notice></div>}
      </div>
      {/* Two-pane master/detail. flex:1 + minHeight:0 keeps the header above it while both panes still scroll on their own. */}
      <div style={{ display: 'grid', gridTemplateColumns: '360px 1fr', flex: 1, minHeight: 0, borderTop: '1px solid var(--bdr)' }}>
      <aside style={{ borderRight: '1px solid var(--bdr)', background: 'var(--bg1)', display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        <div style={{ padding: 14 }}>
          <div style={{ display: 'flex', gap: 4, marginBottom: 10 }}>
            {/* 5.12.304: Recipe missing reads the company list, so it shows only once the company is known */}
            {[['dishes', 'Dishes'], ['prep', 'Prep'], ...(orgId ? [['missing', 'Recipe missing']] : [])].map(([id, label]) => (
              <button key={id} onClick={() => leave(() => { if (mode === 'missing' && id !== 'missing') reload(); setMode(id); setDraft(null); setSelectedKey(null); })} style={{ flex: 1, fontSize:15, fontWeight: 700, minHeight: 44, borderRadius: 10, cursor: 'pointer', background: mode === id ? 'var(--acc)' : 'var(--bg2)', color: mode === id ? '#0b0c10' : 'var(--t3)', border: '1px solid ' + (mode === id ? 'var(--acc)' : 'var(--bdr)') }}>{label}</button>
            ))}
          </div>
          {mode !== 'missing' && <div style={{ position: 'relative' }}>
            <input value={search} onChange={e => setSearch(e.target.value)} placeholder={mode === 'dishes' ? 'Search menu products…' : 'Search prep recipes…'} style={{ ...field, paddingRight: mode === 'prep' ? 40 : 10 }} />
            {mode === 'prep' && <button onClick={newPrep} disabled={locked} title="New prep recipe" style={{ position: 'absolute', top: 4, right: 6, width: 36, height: 36, borderRadius: 6, background: 'var(--acc)', color: '#0b0c10', border: 0, fontSize: 18, cursor: 'pointer', ...(locked ? { opacity: 0.55, cursor: 'default' } : {}) }}>+</button>}
          </div>}
        </div>

        <div style={{ flex: 1, overflowY: 'auto', minHeight: 0 }}>
          {loading && mode !== 'missing' && <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div>}

          {!loading && mode === 'dishes' && dishProducts.length === 0 && <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>No menu products found. Add menu items in Menu manager first.</div>}
          {!loading && mode === 'dishes' && dishProducts.map(x => {
            const sel = String(x.m.id) === String(selectedKey);
            const linked = !!x.recipe;
            return (
              <div key={x.m.id} onClick={() => selectDish(x)} style={{ display: 'flex', alignItems: 'center', gap: 11, padding: '12px 16px', cursor: 'pointer', borderLeft: '3px solid ' + (sel ? 'var(--acc)' : 'transparent'), background: sel ? 'var(--bg2)' : 'transparent' }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize:17, color: 'var(--t1)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{x.label}</div>
                  <div style={{ fontSize:15, marginTop: 2, color: linked ? 'var(--grn)' : 'var(--t4)' }}>{linked ? `✓ recipe · ${x.recipe.lines?.length || 0} ingredient${(x.recipe.lines?.length || 0) === 1 ? '' : 's'}` : 'no recipe yet'}</div>
                </div>
                {!linked && <span style={{ fontSize:15, fontWeight: 700, color: 'var(--t4)', border: '1px solid var(--bdr)', borderRadius: 20, padding: '2px 7px' }}>add</span>}
              </div>
            );
          })}

          {!loading && mode === 'dishes' && unlinked.length > 0 && (
            <>
              <div style={{ padding: '14px 16px 6px', fontSize: 15, fontWeight: 700, color: 'var(--t3)' }}>Recipes with no POS product yet</div>
              {unlinked.map(r => (
                <div key={r.id} onClick={() => selectUnlinked(r)} style={{ display: 'flex', alignItems: 'center', gap: 11, padding: '12px 16px', cursor: 'pointer', borderLeft: '3px solid ' + (r.id === selectedKey ? 'var(--acc)' : 'transparent'), background: r.id === selectedKey ? 'var(--bg2)' : 'transparent' }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize:17, color: 'var(--t1)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.name}</div>
                    <div style={{ fontSize:15, marginTop: 2, color: 'var(--t3)' }}>{`${r.lines?.length || 0} ingredient${(r.lines?.length || 0) === 1 ? '' : 's'} · not sold as anything yet`}</div>
                  </div>
                </div>
              ))}
            </>
          )}

          {!loading && mode === 'prep' && prepRecipes.length === 0 && <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>No prep recipes. Press + to add one (produces a made-here stock item).</div>}
          {!loading && mode === 'prep' && prepRecipes.map(r => {
            const sel = r.id === selectedKey;
            return (
              <div key={r.id} onClick={() => selectPrep(r)} style={{ display: 'flex', alignItems: 'center', gap: 11, padding: '10px 16px', cursor: 'pointer', borderLeft: '3px solid ' + (sel ? 'var(--acc)' : 'transparent'), background: sel ? 'var(--bg2)' : 'transparent' }}>
                <div style={{ width: 32, height: 32, borderRadius: 7, background: 'var(--bg3)', display: 'grid', placeItems: 'center', fontSize:17, flexShrink: 0 }}><Icon name="cookingPot" size={16} /></div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ fontSize:16, color: 'var(--t1)' }}>{r.name}</div>
                  <div style={{ fontSize:15, color: r.outputItemId ? 'var(--t3)' : 'var(--amber)', marginTop: 2 }}>{r.outputItemId ? `→ ${itemName(r.outputItemId)}` : 'No made item yet: open it and pick one'}</div>
                </div>
              </div>
            );
          })}
        </div>
      </aside>

      <main style={{ display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
        {mode === 'missing' && orgId && (
          <div style={{ flex: 1, overflowY: 'auto', padding: '24px 32px 48px', minHeight: 0 }}><RecipeMissing orgId={orgId} /></div>
        )}
        {mode !== 'missing' && !draft && (
          <div style={{ display: 'grid', placeItems: 'center', height: '100%', color: 'var(--t3)', textAlign: 'center', padding: 24 }}>
            <div><Icon name="book" size={38} style={{ margin: '0 auto 10px' }} /><div style={{ fontSize: 15, color: 'var(--t2)' }}>{mode === 'dishes' ? 'Pick a menu product on the left to build its recipe.' : 'Pick a prep recipe, or press + to add one.'}</div></div>
          </div>
        )}
        {mode !== 'missing' && draft && (
          <>
            <div style={{ padding: '18px 32px', borderBottom: '1px solid var(--bdr)', display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
              <div style={{ flex: 1, minWidth: 200 }}>
                <h2 style={{ fontSize: 22, fontWeight: 700, letterSpacing: '-.3px', margin: 0, color: 'var(--t1)' }}>{draft.recipeType === 'MENU' ? (menuMeta.label(menuMeta.byId[String(draft.menuItemId)] || {}) || draft.name) : (draft.name || 'New prep recipe')}</h2>
                <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 3 }}>{draft.recipeType === 'MENU' ? `Dish recipe${menuPrice != null ? ` · sells at ${money(menuPrice)}${menuPriceNet != null && menuPriceNet < menuPrice ? ` (${money(menuPriceNet)} ex VAT)` : ''}` : ''}` : 'Prep / sub-recipe'} · {draft.lines.length} ingredient{draft.lines.length === 1 ? '' : 's'}</div>
              </div>
              <RecipeStats draft={draft} cost={draft.recipeType === 'MENU' ? (costByType[otView === 'all' ? 'dine-in' : otView] || cost) : cost} menuPrice={menuPriceNet} viewType={otView} cur={cur} />
              {draft.id && <button onClick={archive} disabled={locked} style={{ padding: '8px 14px', borderRadius: 8, cursor: 'pointer', background: 'var(--bg2)', border: '1px solid var(--bdr)', color: 'var(--t2)', fontSize:16, ...(locked ? { opacity: 0.55, cursor: 'default' } : {}) }}>Remove</button>}
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '24px 32px 48px', minHeight: 0 }}>
              <div>
                {draft.recipeType === 'MENU' ? (
                  <>
                  {!draft.menuItemId && (
                    <div style={{ marginBottom: 14, maxWidth: 360 }}><label style={lbl}>Sells as</label>
                      <select value="" onChange={e => { if (e.target.value) upd('menuItemId', e.target.value); }} disabled={frozen} style={frozen ? { ...field, opacity: 0.55 } : field} aria-label="Sells as">
                        <option value="">Pick the POS product it sells as</option>
                        {freeProducts.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
                      </select>
                      {/* 5.12.304 (review): which products are listed, and what to do when none is */}
                      <div style={{ fontSize: 15, color: freeProducts.length ? 'var(--t3)' : 'var(--amber)', marginTop: 4 }}>{sellsAsHint(freeProducts.length)}</div>
                    </div>
                  )}
                  {/* 5.12.304 (the owner's rule, 14 Dec 2026): a recipe's Yield is how many portions it makes */}
                  <div style={{ marginBottom: 14, maxWidth: 420 }}><label style={lbl}>Portions this recipe makes</label>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input type="number" min="0" step="any" aria-label="Portions this recipe makes" value={portionsShown(draft)} onChange={e => setDraft(d => ({ ...d, yieldQty: e.target.value, yieldUnit: 'each' }))} disabled={frozen || !yieldLive} style={{ ...field, maxWidth: 200, ...(frozen || !yieldLive ? { opacity: 0.55 } : {}) }} />
                      <span style={{ fontSize: 15, color: 'var(--t3)' }}>{Number(portionsShown(draft)) === 1 ? 'portion' : 'portions'}</span>
                    </div>
                    <div style={{ fontSize: 15, color: 'var(--t3)', marginTop: 4 }}>{yieldLive ? 'A sale takes 1 portion: each amount below divided by this number.' : PORTIONS_WAIT_WORDS}</div>
                  </div>
                  <div style={{ marginBottom: 14, maxWidth: 200 }}><label style={lbl}>GP target %</label><input type="number" min="0" max="100" value={draft.gpTargetPct ?? ''} onChange={e => upd('gpTargetPct', e.target.value)} disabled={frozen} style={frozen ? { ...field, opacity: 0.55 } : field} placeholder="e.g. 70" /></div>
                  </>
                ) : (
                  <>
                    <div style={{ marginBottom: 14 }}><label style={lbl}>Recipe name</label><input value={draft.name} onChange={e => upd('name', e.target.value)} disabled={frozen} style={frozen ? { ...field, opacity: 0.55 } : field} placeholder="e.g. Pizza dough" /></div>
                    <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr', gap: 14, marginBottom: 14 }}>
                      <div><label style={lbl}>Produces (made item)</label>
                        <select value={draft.outputItemId || ''} onChange={e => { const it = madeItems.find(m => m.id === e.target.value); upd('outputItemId', e.target.value || null); if (it) setDraft(d => ({ ...d, yieldUnit: yieldUnitForMade(d.yieldUnit, it.baseUnit) })); }} disabled={frozen} style={frozen ? { ...field, opacity: 0.55 } : field}>
                          <option value="">Choose a made here item</option>
                          {madeItems.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
                        </select>
                      </div>
                      <div><label style={lbl}>Yield qty</label><input type="number" min="0" step="any" value={draft.yieldQty} onChange={e => upd('yieldQty', e.target.value)} disabled={frozen} style={frozen ? { ...field, opacity: 0.55 } : field} /></div>
                      <div><label style={lbl}>Yield unit</label><UnitSelect value={draft.yieldUnit} onChange={v => upd('yieldUnit', v)} width="100%" disabled={frozen} /></div>
                      <div><label style={lbl}>{activeWord('Wastage')} %</label><input type="number" min="0" max="100" value={draft.wastagePct} onChange={e => upd('wastagePct', e.target.value)} disabled={frozen} style={frozen ? { ...field, opacity: 0.55 } : field} /></div>
                    </div>
                    {/* 5.12.304 (review): another recipe here makes the same item (a copy): the prep plan would ask for it twice */}
                    {sharedMade && <div style={{ marginTop: -6, marginBottom: 14, fontSize: 15, color: 'var(--amber)' }}>{sharedMade}</div>}
                    {/* 5.12.304: the prep plan caps how far ahead a batch is made by this */}
                    <div style={{ marginBottom: 14, maxWidth: 240 }}><label style={lbl}>Shelf life (days)</label>
                      <input type="number" min="0" step="1" aria-label="Shelf life (days)" value={shelfShown ?? ''} disabled={frozen || shelfShown == null} onChange={e => upd('shelfLifeDays', e.target.value)} style={frozen || shelfShown == null ? { ...field, opacity: 0.55 } : field} placeholder={shelfShown == null ? (toolsState === 'loading' ? 'Reading…' : 'Not available now') : 'No limit'} />
                      <div style={{ fontSize: 15, color: 'var(--t3)', marginTop: 4 }}>The prep plan never makes this further ahead than its shelf life.</div>
                    </div>
                  </>
                )}

                {draft.recipeType === 'MENU' && (
                  <div style={{ marginBottom: 16 }}>
                    <label style={lbl}>Order type</label>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button onClick={() => setOtView('all')} style={otCard(otView === 'all')}>
                        <div style={otCardTop}>All order types</div>
                        <div style={otCardSub}>Edit the base recipe</div>
                      </button>
                      {RECIPE_ORDER_TYPES.map(ot => {
                        const c = costByType[ot];
                        const plate = c && !c.error ? c.plateCost : null;
                        const gp = (plate != null && menuPriceNet != null) ? gpPct(menuPriceNet, plate) : null;
                        const tgt = draft.gpTargetPct === '' || draft.gpTargetPct == null ? null : Number(draft.gpTargetPct);
                        const below = gp != null && tgt != null && gp < tgt;
                        const extra = (draft.lines || []).filter(l => Array.isArray(l.orderTypes) && l.orderTypes.includes(ot)).length;
                        return (
                          <button key={ot} onClick={() => setOtView(ot)} style={otCard(otView === ot)}>
                            <div style={otCardTop}>{ORDER_TYPE_LABELS[ot]}{extra ? ` · +${extra}` : ''}</div>
                            <div style={{ ...otCardSub, color: gp == null ? 'var(--t3)' : (below ? 'var(--red)' : 'var(--grn)') }}>
                              {gp == null ? '—' : `GP ${gp.toFixed(1)}%`}{plate != null ? ` · ${money(plate)}` : ''}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                    <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 7 }}>
                      {otView === 'all'
                        ? `Editing the base recipe. These items apply to every order type. Pick an order type above to add items just for it (e.g. a disposable cup for ${activeUsWords() ? 'to go orders' : 'takeaway'}).`
                        : otView === 'drive-thru'
                        ? activeText('Showing Drive thru: shared base items, plus the [[Takeaway]] items (drive thru uses them until an item is tagged Drive thru), plus any added just for Drive thru. New items you add here apply to Drive thru only.')
                        : `Showing ${ORDER_TYPE_LABELS[otView]}: shared base items plus any added just for ${ORDER_TYPE_LABELS[otView]}. New items you add here apply to ${ORDER_TYPE_LABELS[otView]}${activeUsWords() ? ' orders' : ''} only. Widen them with the “Applies to” control.`}
                    </div>
                  </div>
                )}

                <label style={lbl}>Ingredients{draft.recipeType === 'MENU' && otView !== 'all' ? ` · ${ORDER_TYPE_LABELS[otView]}` : ''}</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10 }}>
                  {(() => {
                    // In a specific order-type view, show base (untagged) lines + lines scoped to that
                    // type; in "all" view show everything. Keep each line's ORIGINAL index for edits.
                    // Drive thru also shows the takeaway lines until a line is tagged Drive thru, the
                    // same rule costing and depletion use (draft.lines is that recipe context).
                    const visible = draft.lines
                      .map((l, i) => ({ l, i }))
                      .filter(({ l }) => draft.recipeType !== 'MENU' || otView === 'all' || lineAppliesToOrderType(l, otView, draft.lines));
                    if (visible.length === 0) {
                      return <div style={{ fontSize:15, color: 'var(--t3)' }}>{draft.lines.length === 0
                        ? 'No ingredients yet. Add stock items below (e.g. the Heineken keg, used 0.5 pt).'
                        : `No items for ${ORDER_TYPE_LABELS[otView] || 'this order type'} yet. Add one below (e.g. a disposable cup).`}</div>;
                    }
                    return visible.map(({ l, i }) => {
                    const comp = ctx.itemsById[l.componentItemId];
                    const noCost = comp && (comp.currentCost == null || !(comp.currentCost > 0)) && comp.kind !== 'MADE';
                    let lc = null, convErr = false;
                    // 5.12.304: over the line's Usable %, the same sum the plate cost adds (siteLineCost)
                    if (comp) { try { lc = siteLineCost(l, comp, ctx); } catch { convErr = true; } }
                    const scoped = draft.recipeType === 'MENU' && Array.isArray(l.orderTypes) && l.orderTypes.length;
                    return (
                      <div key={i} style={{ background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 7, padding: '8px 10px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize:16, color: 'var(--t1)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{itemName(l.componentItemId)}</div>
                            <div style={{ fontSize:15, color: noCost ? 'var(--red)' : 'var(--t3)', marginTop: 1 }}>
                              {noCost ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="warn" size={12} />no price set, add a supplier price on this item</span> : (comp ? `${fmtCost(comp.currentCost, cur)} / ${comp.baseUnit}` : '')}
                            </div>
                          </div>
                          <span style={{ fontSize:15, color: 'var(--t3)' }}>uses</span>
                          <input type="number" min="0" step="any" value={l.qty} onChange={e => updLine(i, 'qty', e.target.value)} disabled={frozen} placeholder="qty" style={{ ...field, width: 100, ...(frozen ? { opacity: 0.55 } : {}) }} />
                          {comp
                            ? <select value={l.unit} onChange={e => updLine(i, 'unit', e.target.value)} disabled={frozen} style={{ ...field, width: 128, ...(frozen ? { opacity: 0.55 } : {}) }}>
                                {unitOptions(comp, sameDimGlobals(comp.baseUnit)).map(o => <option key={o.token} value={o.token}>{o.label}</option>)}
                              </select>
                            : <UnitSelect value={l.unit} onChange={v => updLine(i, 'unit', v)} width={92} disabled={frozen} />}
                          <input type="number" min="1" max="100" step="any" aria-label="Usable %" title="Usable %: how much of the amount is left after trim" value={l.usablePct ?? 100} onChange={e => updLine(i, 'usablePct', e.target.value)} disabled={frozen} style={{ ...field, width: 64, ...(frozen ? { opacity: 0.55 } : {}) }} />
                          <span style={{ fontSize:15, color: 'var(--t3)' }}>% usable</span>
                          <span style={{ fontSize:16, color: 'var(--t3)' }}>=</span>
                          <span style={{ width: 74, textAlign: 'right', fontSize:17, fontWeight: 600, color: convErr ? 'var(--red)' : 'var(--t1)' }}>{convErr ? 'unit?' : lc == null ? '—' : money(lc)}</span>
                          <button onClick={() => rmLine(i)} disabled={frozen} style={{ background: 'transparent', border: 0, color: 'var(--t3)', cursor: 'pointer', fontSize: 16, ...(frozen ? { opacity: 0.55, cursor: 'default' } : {}) }}>×</button>
                        </div>
                        {draft.recipeType === 'MENU' && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 7, paddingTop: 7, borderTop: '1px dashed var(--bdr)' }}>
                            <span style={{ fontSize:15, color: 'var(--t3)' }}>Applies to</span>
                            <AppliesTo value={l.orderTypes} onChange={(v) => updLine(i, 'orderTypes', v)} disabled={frozen} />
                            {!scoped && <span style={{ fontSize:15, color: 'var(--t4)' }}>shared across every order type</span>}
                          </div>
                        )}
                      </div>
                    );
                    });
                  })()}
                </div>
                <IngredientPicker items={items} onPick={addLine} disabled={frozen} cur={cur} />
                {draft.id && <RecipeFactsLine siteId={locId} recipeId={draft.id} menuItemId={draft.recipeType === 'MENU' ? draft.menuItemId : null} />}

                {/* 5.12.317: a saved recipe's method is its Steps, below */}
                {!(draft.id && detail?.steps_version != null) && <div style={{ marginTop: 16 }}><label style={lbl}>Method (optional): one step per line</label><textarea value={draft.method || ''} onChange={e => upd('method', e.target.value)} disabled={frozen} style={{ ...field, minHeight: 64, resize: 'vertical', ...(frozen ? { opacity: 0.55 } : {}) }} /></div>}

                <button onClick={save} disabled={saving || frozen} style={{ marginTop: 16, padding: '10px 22px', borderRadius: 8, background: 'var(--acc)', color: '#0b0c10', border: 0, fontSize:17, fontWeight: 700, cursor: 'pointer', opacity: saving ? 0.6 : 1, ...(frozen ? { opacity: 0.55, cursor: 'default' } : {}) }}>
                  {saving ? 'Saving…' : draft.id ? 'Save recipe' : 'Create recipe'}
                </button>
                <OneSiteRecipeTools draft={draft} detail={detail} state={toolsState} why={toolsOn ? (mine?.why ?? null) : null} siteId={locId} locked={locked}
                  isSaved={draftIsSaved(draft, recipes.find(x => x.id === draft.id), detailShelf)} products={freeProducts}
                  madeName={draft.recipeType !== 'MENU' && draft.outputItemId ? madeNameOf(draft.outputItemId) : ''}
                  onChanged={() => reload(keepOpen(draft))}
                  onDetailChanged={() => setDetailTick(t => t + 1)} onStepsDirty={onStepsDirty} onStepsSaving={setStepsSaving}
                  onOpenRecipe={(companyRef) => reload({ companyRef })} />
              </div>
            </div>
          </>
        )}
      </main>
      </div>
      {confirmDialog}
      {swapOpen && <SwapIngredientModal orgId={orgId} notice={swapNotice} onClose={() => setSwapOpen(false)} onDone={() => { setSwapOpen(false); reload(keepOpen(draft)); }} />}
    </div>
  );
}

function RecipeStats({ draft, cost, menuPrice, viewType, cur = null }) {
  // 5.12.304 (review): plain words, never the costing engine's own text (it names an item id)
  if (cost?.error) return <div style={{ fontSize:15, color: 'var(--red)', maxWidth: 220, textAlign: 'right' }}>{COST_UNREADABLE}</div>;
  // 5.12.304: a dish's plate is 1 portion (the recipe total over the portions it makes)
  const plate = draft.recipeType === 'MENU' ? cost?.plateCost : cost?.costPerYieldBase;
  const stat = (label, val, color) => (
    <div><div style={{ fontSize:15, color: 'var(--t3)' }}>{label}</div><div style={{ fontSize: 18, fontWeight: 700, color: color || 'var(--t1)' }}>{val}</div></div>
  );
  if (draft.recipeType !== 'MENU') {
    return <div style={{ display: 'flex', gap: 20, textAlign: 'right' }}>{stat('Cost', plate == null ? '—' : money(plate, cur))}<div style={{ fontSize:15, color: 'var(--t3)', alignSelf: 'flex-end' }}>per {draft.yieldUnit}</div></div>;
  }
  const price = menuPrice == null ? null : Number(menuPrice);
  const gp = price != null && plate != null ? gpPct(price, plate) : null;
  const target = draft.gpTargetPct === '' || draft.gpTargetPct == null ? null : Number(draft.gpTargetPct);
  const below = gp != null && target != null && gp < target;
  return (
    <div style={{ textAlign: 'right' }}>
      <div style={{ display: 'flex', gap: 20 }}>
        {stat('Plate cost', plate == null ? '—' : money(plate, cur))}
        {/* 5.12.304: a dish of more than 1 portion also shows what the whole recipe costs */}
        {cost?.portions != null && cost.portions !== 1 && stat(allPortionsLabel(cost.portions), money(cost.totalCost, cur))}
        {stat('Food cost', price != null && plate != null ? (foodCostPct(plate, price)?.toFixed(1) + '%') : '—')}
        {stat('GP', price != null && plate != null ? money(gpAmount(price, plate), cur) : '—')}
        {stat('GP %', gp == null ? '—' : gp.toFixed(1) + '%', below ? 'var(--red)' : 'var(--grn)')}
      </div>
      <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 3 }}>
        {cost?.portions != null && cost.portions !== 1 ? `1 of ${Math.round(cost.portions * 1000) / 1000} portions · ` : ''}{viewType && viewType !== 'all' ? `for ${ORDER_TYPE_LABELS[viewType] || viewType}` : 'base · all order types'}
      </div>
    </div>
  );
}

// "Applies to" selector for a recipe line — which order types it counts toward. No selection (or
// every type) = the shared base recipe (stored as null), so the line applies to every order type.
function AppliesTo({ value, onChange, disabled = false }) {
  const [open, setOpen] = useState(false);
  const sel = Array.isArray(value) && value.length ? value : null;
  const summary = !sel ? 'All order types' : sel.map(t => ORDER_TYPE_LABELS[t] || t).join(', ');
  const toggle = (t) => {
    const cur = new Set(sel || []);
    if (cur.has(t)) cur.delete(t); else cur.add(t);
    const arr = RECIPE_ORDER_TYPES.filter(x => cur.has(x));   // canonical order
    onChange(arr.length === 0 || arr.length === RECIPE_ORDER_TYPES.length ? null : arr);
  };
  const row = (active, onClick, label) => (
    <button onClick={onClick} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 12px', fontSize:15, background: active ? 'var(--bg3)' : 'transparent', color: 'var(--t1)', border: 0, borderTop: '1px solid var(--bdr)', cursor: 'pointer' }}>{active ? '✓ ' : '   '}{label}</button>
  );
  return (
    <div style={{ position: 'relative' }}>
      <button onClick={() => { if (!disabled) setOpen(o => !o); }} disabled={disabled} title="Choose which order types this ingredient applies to"
        style={{ fontSize:15, fontWeight: 600, padding: '3px 9px', borderRadius: 20, cursor: 'pointer', border: '1px solid ' + (sel ? 'var(--acc)' : 'var(--bdr)'), background: 'var(--bg2)', color: sel ? 'var(--acc)' : 'var(--t2)' }}>
        {sel ? <Icon name="tag" size={12} style={{ display: 'inline-block', verticalAlign: '-2px', marginRight: 4 }} /> : ''}{summary} ▾
      </button>
      {open && (
        <>
          <div onClick={() => setOpen(false)} style={{ position: 'fixed', inset: 0, zIndex: 9 }} />
          <div style={{ position: 'absolute', zIndex: 10, top: '100%', left: 0, marginTop: 4, background: 'var(--bg2)', border: '1px solid var(--bdr)', borderRadius: 8, boxShadow: '0 10px 30px rgba(0,0,0,0.3)', overflow: 'hidden', minWidth: 180 }}>
            <button onClick={() => { onChange(null); setOpen(false); }} style={{ display: 'block', width: '100%', textAlign: 'left', padding: '8px 12px', fontSize:15, fontWeight: 600, background: !sel ? 'var(--bg3)' : 'transparent', color: 'var(--t1)', border: 0, cursor: 'pointer' }}>{!sel ? '✓ ' : '   '}All order types</button>
            {RECIPE_ORDER_TYPES.map(t => row(!!sel?.includes(t), () => toggle(t), ORDER_TYPE_LABELS[t]))}
          </div>
        </>
      )}
    </div>
  );
}

function IngredientPicker({ items, onPick, disabled = false, cur = null }) {
  const [q, setQ] = useState('');
  const [focused, setFocused] = useState(false);
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase();
    return items.filter(i => !i.archivedAt && (!s || i.name.toLowerCase().includes(s))).slice(0, 10);
  }, [q, items]);
  return (
    <div style={{ position: 'relative' }}>
      <input value={q} onChange={e => setQ(e.target.value)} onFocus={() => setFocused(true)} onBlur={() => setTimeout(() => setFocused(false), 150)} placeholder="Add an ingredient (search your stock items)…" disabled={disabled} style={disabled ? { ...field, opacity: 0.55 } : field} />
      {focused && matches.length > 0 && (
        <div style={{ position: 'absolute', zIndex: 5, left: 0, right: 0, background: 'var(--bg2)', border: '1px solid var(--bdr)', borderRadius: 8, marginTop: 4, overflow: 'hidden', boxShadow: '0 10px 30px rgba(0,0,0,0.3)', maxHeight: 280, overflowY: 'auto' }}>
          {matches.map(i => (
            <div key={i.id} onClick={() => { onPick(i); setQ(''); }} style={{ padding: '9px 12px', cursor: 'pointer', fontSize:16, color: 'var(--t1)', display: 'flex', justifyContent: 'space-between' }}>
              <span>{i.name}</span><span style={{ color: 'var(--t3)', fontSize:15 }}>{i.kind === 'MADE' ? 'prep · ' : ''}{fmtCost(i.currentCost, cur)}/{i.baseUnit}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
