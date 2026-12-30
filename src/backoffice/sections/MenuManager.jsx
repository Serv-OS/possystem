/**
 * Menu Manager — designed to mirror the POS experience
 *
 * MENTAL MODEL (matches Toast / Square / Lightspeed):
 *
 *  Menu tab
 *  ├── Left: Category tree  (same order as POS nav)
 *  ├── Centre: Item GRID    (same cards as POS, drag to reorder)
 *  └── Right: Item editor   (slide-in, all config in one place)
 *       ├── Details
 *       ├── Variants   ← add size/type variations inline (no drag-to-link)
 *       ├── Modifiers  ← tick modifier groups; set required/max
 *       ├── Pricing    ← per-channel overrides
 *       └── Allergens
 *
 *  Modifier groups tab
 *  ├── Group list
 *  └── Group editor: add options as name+price pairs directly (no sub-item concept)
 *
 *  Instruction groups tab
 *  └── Same — options are plain strings
 */
import { useState, useMemo, useCallback, useEffect, useRef, createContext, useContext } from 'react';
import { attachCatOptions, splitLockedTargets, lockedResultLine } from '../../lib/menu/modifierAttach';
import { useStore, findDuplicateProductName, bulkUpdateMenuItems, bulkSummaryWords, runInMenuWriteQueue, MENU_WAIT_MS, loadVenueMenu, tabVenue } from '../../store';
import { msmManagedState, subscribeMsmManaged, isMsmManaged, msmManagedMenuRole, msmMenuDeleteWords, msmCategoryDeleteWords, msmSiteOnlyCategory } from '../../lib/msm/msmManaged.js';
import { siteCategoryAddWords, siteCategoryDeleteWords } from '../../lib/categoryDelete.js';
import { itemLock, groupLock, OWNED_TAX_KEYS } from '../../lib/msm/msmLock.js';
import { ONCE_EACH, isOnceEach, isSeveral } from '../../lib/choiceKinds.js';
import { SOLD_AS_TYPES, SOLD_AS_WORDS, notSoldAs, toggleSoldAs, withNotSoldAs, soldAsSummary, sameSoldAs } from '../../lib/soldAs.js';
import { MsmLockBanner, MsmLocked } from './msm/MsmLockNote';
import { useConfirm } from './msm/useConfirm';
import { useMsmLockState } from './msm/useMsmLockState';
import { withTimeout } from '../../lib/withTimeout';
import { venueTaxRates } from '../../lib/rowMapping';
import { Icon, EmojiIcon, hasIcon } from '../../components/ServOSIcons';
import { categoryFormOf, categoryFormPatch } from '../../lib/categoryForm';
import { beginDrag, dragOver } from '../../lib/dragReorder';
import { sortCategoriesForMenu, menuById } from '../../lib/menuCategoryOrder';
import { matchGroups, matchItems, attachableItems, itemsCarrying, attachPatches, detachPatches,
         attachButtonLabel, attachResultLine, displayNameOf, expandPicks, sizesOf } from '../../lib/menu/modifierAttach';
// PIZZA_* are used by PizzaBuilder below in unconditional JSX — without them the
// pizza tab throws ReferenceError during render and main.jsx's ErrorBoundary
// swaps the WHOLE app (POS shell included) for the red error page.
import { PIZZA_SIZES, PIZZA_BASES, PIZZA_CRUSTS, PIZZA_TOPPINGS } from '../../data/seed';
import { allergenOptionsFor, foodLawWords } from '../../lib/foodLaw';
import { supabase, isMock, getLocationId } from '../../lib/supabase';
import { uploadProductImage, deleteProductImage, saveQuickScreenIds, readQuickScreenIds, setMenuItemScope, linkCategoryToMenu, unlinkCategoryFromMenu, fetchMenuCategoryLinks, readSharedMastersMissingAt, pullSharedProductsTo, masterTaxRatesForCopies } from '../../lib/db';
import { reportSave } from '../../lib/saveHealth';
import { bulkScopeTargets, runBulkScope, bulkScopeWords, bulkScopeConfirmWords, bulkScopeResendWords } from '../../lib/bulkScope';
import { heldByNameWords } from '../../lib/bulkScope';   // 15 Dec 2026: shared products a name holds back here
import { rankQuickPicks, DAYPARTS } from '../../lib/quickRank';
import { getLocationConfig } from '../../lib/locationTime';
// v4.7.8: per-menu pricing tier UI (item-level)
import PerMenuPricingTiers from './PerMenuPricingTiers';
import MenuOnePrice from './MenuOnePrice';
import MenuNameBox from './MenuNameBox';
import ComboStepsTab from './ComboStepsTab';   // 5.12.123: the Steps tab of a Combo product
import { comboHasSteps, comboSteps, COMBO_WORDS } from '../../lib/combo.js';
import MenuItemFactsPanel from './stock/MenuItemFactsPanel';   // v5.11.93 (multi site stock Drop 2): 'From the recipe at this site'
import MenuImportModal from '../components/MenuImportModal';
// v5.8.65: category kiosk photo (saves on its own, not part of CatModal's form)
import CategoryPhotoField from '../components/CategoryPhotoField';
import { CATEGORY_PHOTO_COPY, categoryPhotoUrl } from '../../lib/categoryPhoto';
// 5.12.57: price boxes show the venue's own symbol ($ for a US venue), never a typed pound.
import { money, getActiveCurrencyCode, currencySymbol } from '../../lib/currency';
import { activeTaxWords } from '../../lib/taxWords';
import { orderOptionFlow } from '../../lib/optionFlow';
// v5.5.813: recipe-derived cost + GP% on the Items list. Same engine + same
// ex-VAT net-price basis as Inventory → Reports → Recipe GP, so the two screens
// can never disagree about a dish's margin.
import { fetchRecipes, buildCostingCtx, costRecipeWith } from '../../lib/stock/recipes';
import { stockApi } from '../../lib/stock/stockApi';
import { readPlateCostMap, costOrFallback } from '../../lib/stock/plateCostsRead';
import { addPackageCosts } from './msm/useSiteCosts';
import { resolveTaxRate, netOf, formatRateLabel } from '../../lib/tax';
import { profileLabel, rateLabel, taxRuleFor, taxRuleWords, venueRunsOnProfiles, productsOnOldRate } from '../../lib/taxProfileWords';
import { DIET_TAGS } from '../../lib/dietary';
import { isLegacyMirror } from '../../lib/taxCompute';
import { productsWithoutOwnRate } from '../../lib/venueTaxRates';
import { planBulkTax, bulkTaxWords, isSharedCopy, taxRefreshed } from '../../lib/bulkTax';
import { isOptionOnlyItem, moveMainProductOptions, resolveSoldAlone, optionPicture, resolveOptionItem, inNameRule, nameTakenWords, unarchiveNameWords, duplicateNameGroups, duplicateNameWords, duplicateNameShortWords, shareNameTakenSummary } from '../../lib/menuRules';
import { categoryVisibleInMenu, categoriesOnNoMenu } from '../../lib/menuMembership';
// Price boxes select their whole value on the first click or Tab, so typing
// replaces the number instead of landing next to the 0.
import { selectOnFocus } from '../../lib/selectOnFocus';
// v5.8.100: the short code we give ezCater and other partners for a product.
import {
  ITEM_CODE_MAX, ITEM_CODE_HELP, checkItemCode, codeOf, loadItemCodes,
  suggestItemCode, takenItemCodes,
} from '../../lib/itemCode';
import { compareMenuItems } from '../../lib/menuItemOrder.js';
// 30 Dec 2026: one level of nested groups, never two (every ordering screen shows one level only).
import { nestedChoices, deepChains, wouldNestTooDeep, NESTED_WORDS, chainWords } from '../../../supabase/functions/_shared/nestedGroups.js';
import { activeText, activeWord } from '../../lib/venueWords.js';   // 5.12.313: UK and US words
import { localeString } from '../../lib/venueDates.js';   // 5.12.313: the venue's way

// 27 Sep 2026: the tax rates a product here may use are THIS venue's only. Leeds had no rates
// of its own; the Back Office still held Train Station's from the last push and offered them,
// and "Apply to all" wrote Train Station's rate ids into 430 Leeds products. Demo mode has one
// pretend venue, so it keeps every rate. (A rate a till took unchecked from an old push is not
// this venue's either: lib/rowMapping.js venueTaxRates.)
// 27 Sep 2026: "this venue" is the one THIS tab resolved (store tabVenue), everywhere in this
// section. rpos-bo-location is shared by every tab, so a venue switch in another Back Office tab
// used to point this tab's rates, Apply to all, archives and shared pulls at that other venue.
const venueRatesOf = (rates) => (isMock ? (rates || []) : venueTaxRates(rates, tabVenue()));
// The rates a screen OFFERS: this venue's own that are switched on (27 Sep 2026, the tax root
// cause port). An inactive rate charges nothing (lib/tax.js resolveTaxRate).
const liveVenueRatesOf = (rates) => venueRatesOf(rates).filter(r => r && r.active !== false);
const NO_VENUE_RATES = 'This venue has no tax rates yet';

// Dietary tags: the one list is lib/dietary.js DIET_TAGS (head office's product sheet ticks the
// same four).

// ── Add a size (v5.8.70) ──────────────────────────────────────────────────────
// Options only ever live on SIZES (lib/menuRules.js rule 5). Adding a size to an item that
// still has options on its main product (set before it had sizes) moves them: the new size and
// every size with none get a copy, and the main product is cleared. Before v5.8.70 the options
// stayed on the main product, hidden in the Modifiers tab, and the kiosk read them wrongly.
// Every add a size button below goes through here.
function addSizeTo(main, sizeFields, menuItems, addMenuItem, updateMenuItem) {
  if (!main) return addMenuItem(sizeFields);
  const NEW = '__new_size__';
  const liveSizes = (menuItems || []).filter(c => c.parentId === main.id && !c.archived);
  const move = moveMainProductOptions(main, [...liveSizes, { id: NEW }]);
  const forNew = move?.sizePatches.find(p => p.id === NEW)?.patch || {};
  const created = addMenuItem({
    ...sizeFields,
    parentId: main.id,
    assignedModifierGroups: forNew.assignedModifierGroups || sizeFields.assignedModifierGroups || [],
    assignedInstructionGroups: forNew.assignedInstructionGroups || sizeFields.assignedInstructionGroups || [],
  });
  if (move) {
    for (const { id, patch } of move.sizePatches) if (id !== NEW) updateMenuItem(id, patch);
    updateMenuItem(main.id, move.mainPatch);
  }
  return created;
}

// ── Clone item helper ─────────────────────────────────────────────────────────
async function cloneItem(item, menuItems, addMenuItem, updateMenuItem, markBOChange, showToast, setSelItemId) {
  const baseName = item.menuName || item.name || 'Item';
  const cloneName = window.prompt('Name for the cloned item:', `${baseName} (Copy)`);
  if (!cloneName?.trim()) return; // cancelled

  const name = cloneName.trim();

  // DUPLICATE-NAME GUARD (v5.5.797) — refuse a clone name that matches a live
  // top-level product (trimmed, case-insensitive). Native alert: store toasts
  // don't render in ?mode=office, and this flow already uses window.prompt.
  // 15 Dec 2026 (lib/menuRules.js rule 12): any live item, sub items too, so a cloned sub item
  // never shares a name either. A cloned size is not cloned on its own (its product is).
  const dup = findDuplicateProductName(menuItems, name);
  if (dup) {
    window.alert(nameTakenWords(name, dup));
    return;
  }

  const liveSizesOfSource = item.type === 'variants'
    ? menuItems.filter(c => c.parentId === item.id && !c.archived) : [];
  const sizeMove = moveMainProductOptions(item, liveSizesOfSource);
  const movedFor = (child) => sizeMove?.sizePatches.find(p => p.id === child.id)?.patch || {};

  // Clone the parent item — strip id, parentId, keep everything else
  const newItem = addMenuItem({
    name, menuName: name, receiptName: name, kitchenName: name,
    description:              item.description || '',
    type:                     item.type === 'variants' ? 'simple' : (item.type || 'simple'),
    cat:                      item.cat,
    cats:                     item.cats || [],
    price:                    item.price,
    pricing:                  item.pricing ? { ...item.pricing } : { base: item.price || 0 },
    allergens:                [...(item.allergens || [])],
    tags:                     [...(item.tags || [])],
    // v5.8.70: a clone of an item with sizes never copies options onto its main product; they
    // go onto the cloned sizes (lib/menuRules.js rule 5, sizeMove below).
    assignedModifierGroups:   sizeMove ? [] : [...(item.assignedModifierGroups || [])],
    assignedInstructionGroups:sizeMove ? [] : [...(item.assignedInstructionGroups || [])],
    optionGroupOrder:         Array.isArray(item.optionGroupOrder) ? [...item.optionGroupOrder] : null,   // v5.5.948 combined flow order
    modifierGroups:           item.modifierGroups ? [...item.modifierGroups] : undefined,
    visibility:               { ...(item.visibility || { pos:true, kiosk:true, online:true }) },
    // The copy keeps the source's choice. With none, a sub item is not sold alone and every
    // other type is (lib/menuRules.js rule 6). This was "?? true", which made every cloned
    // sub item a product.
    soldAlone:                resolveSoldAlone(item),
    centreId:                 item.centreId || null,
    sortOrder:                (item.sortOrder ?? 0) + 1,
  });
  // Store-level backstop (stale list race) — same rule, same message
  if (!newItem) {
    window.alert(nameTakenWords(name, findDuplicateProductName(useStore.getState().menuItems, name)));
    return;
  }

  // Clone child variants if the original has sizes
  if (item.type === 'variants') {
    const children = menuItems.filter(c => c.parentId === item.id && !c.archived)
      .sort(compareMenuItems);

    // Update the cloned parent to be variants type
    await new Promise(r => setTimeout(r, 100)); // let addMenuItem settle
    const newParentId = useStore.getState().menuItems.slice(-1)[0]?.id;
    if (newParentId) {
      updateMenuItem(newParentId, { type: 'variants' });
      children.forEach((child, i) => {
        addMenuItem({
          name: child.menuName || child.name,
          menuName: child.menuName || child.name,
          receiptName: child.receiptName || child.name,
          kitchenName: child.kitchenName || child.name,
          type: 'simple',
          parentId: newParentId,
          cat: item.cat,
          price: child.price,
          pricing: child.pricing ? { ...child.pricing } : { base: child.price || 0 },
          allergens: [...(child.allergens || [])],
          tags: [...(child.tags || [])],
          assignedModifierGroups: [...(movedFor(child).assignedModifierGroups || child.assignedModifierGroups || [])],
          assignedInstructionGroups: [...(movedFor(child).assignedInstructionGroups || child.assignedInstructionGroups || [])],
          sortOrder: i,
        });
      });
    }
  }

  markBOChange();
  showToast(`"${name}" cloned`, 'success');

  // Select the new item
  setTimeout(() => {
    const all = useStore.getState().menuItems;
    const newest = all.filter(i => i.name === name).slice(-1)[0];
    if (newest) setSelItemId(newest.id);
  }, 150);
}


// ── Archive a variant / size row ──────────────────────────────────────────────
// Detaches a size from its parent and archives it. Two callers: the list view's
// inline × and the item editor's Variants tab — both used to fire this as
// `.then(({error}) => console.error(...))` under an unconditional green toast, so
// a rejected write left the size selling on every other till while the operator
// was told it was gone.
//   • reportSave so a failing session raises the Back Office save-health banner
//   • .eq('location_id') — the v5.5.834 modifier-group precedent (store/index.js
//     ~862): filtering on `id` alone is a cross-tenant hazard the moment two
//     venues share a row id
// Returns { error }; the caller reverts its optimistic state and warns on error.
async function archiveVariantRow(id) {
  if (isMock) return { error: null };
  const locId = tabVenue() || await getLocationId().catch(() => null);
  if (!locId || locId === 'loc-demo') {
    const error = new Error('No location');
    reportSave('variant archive', error);
    return { error };
  }
  const { data, error } = await supabase.from('menu_items')
    .update({ archived: true, parent_id: null, updated_at: new Date().toISOString() })
    .eq('id', id)
    .eq('location_id', locId)
    .select('id');
  // An update that matched NO rows comes back as a plain success with an empty body —
  // a row RLS hides, or one carrying a different location_id than this session resolved,
  // reads exactly like a save. Ask for the id back and treat nothing as the failure it is.
  const err = error || (!data || data.length === 0
    ? new Error('Variant archive matched 0 rows, RLS blocked it or the row is scoped to another location')
    : null);
  reportSave('variant archive', err);
  return { error: err };
}

// Drive thru (16 Sep 2026): an explicit 'drive-thru' override wins. With none set, both tax
// engines (src/lib/tax.js and src/lib/taxEngine.js) fall back to the takeaway override, then
// the item default, so a venue that never sets one taxes drive thru as takeaway.
// 8 Oct 2026 (Peter): a Collect sale and an online collection read the Takeaway override too,
// and a bar tab reads the Bar override (src/lib/taxRule.js taxOrderTypeKey, the one rule). The
// notes below say so next to the rows. Counter stays for now (nothing sells under it; a later
// clean up decides).
const ORDER_TYPES_TAX = ['dine-in', 'takeaway', 'delivery', 'bar', 'counter', 'drive-thru'];
const ORDER_TYPE_TAX_LABEL = { 'dine-in':'Dine-in', get takeaway() { return activeWord('Takeaway'); }, delivery:'Delivery', bar:'Bar', counter:'Counter', 'drive-thru':'Drive thru' };
const ORDER_TYPE_TAX_NOTE = { get takeaway() { return activeText('[[Collection]] and online [[collection]] use the [[Takeaway]] rate.'); }, bar:'Bar tabs use the Bar rate.' };

// ── Item codes (v5.8.100) ────────────────────────────────────────────────────
// Every product's code at this venue, read once and shared by every editor that
// opens. Two reasons it is read from the table rather than taken off the store:
//
//   1. FEATURE DETECT. menu_items.item_code does not exist until Peter runs
//      20260917_OPS_menu_item_code.sql by hand. If the read says the column is
//      missing, the field is simply not rendered and nothing else changes.
//   2. ARCHIVED PRODUCTS STILL HOLD THEIR CODE. The database's unique index
//      does not care that a product was archived, and the store only holds live
//      ones, so a duplicate check against the store alone would accept a code
//      the database then refuses.
let _itemCodes = { locId: null, at: 0, supported: null, codes: new Map() };
const ITEM_CODES_TTL_MS = 60000;

function useItemCodes() {
  const [state, setState] = useState(() => ({ supported: _itemCodes.supported, codes: _itemCodes.codes }));

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // Local dev has no Supabase at all, so there is nothing to detect.
      if (isMock || !supabase) { if (!cancelled) setState({ supported: false, codes: new Map() }); return; }
      const locId = tabVenue();
      if (!locId) { if (!cancelled) setState({ supported: false, codes: new Map() }); return; }
      const fresh = _itemCodes.locId === locId
        && _itemCodes.supported !== null
        && (Date.now() - _itemCodes.at) < ITEM_CODES_TTL_MS;
      if (fresh) { if (!cancelled) setState({ supported: _itemCodes.supported, codes: _itemCodes.codes }); return; }
      const r = await loadItemCodes(supabase, locId);
      if (cancelled) return;
      _itemCodes = { locId, at: Date.now(), supported: r.supported, codes: r.codes };
      setState({ supported: r.supported, codes: r.codes });
    })();
    return () => { cancelled = true; };
  }, []);

  // What we just saved, so the next editor opened in this session sees it. The
  // cache is also marked stale, because the database is the real answer: if it
  // refused the code as a duplicate the save kept everything else, and the next
  // read shows the truth rather than our optimistic copy.
  const remember = useCallback((id, code) => {
    if (!id) return;
    if (code) _itemCodes.codes.set(String(id), code);
    else _itemCodes.codes.delete(String(id));
    _itemCodes = { ..._itemCodes, at: 0, codes: new Map(_itemCodes.codes) };
    setState({ supported: _itemCodes.supported, codes: _itemCodes.codes });
  }, []);

  return { supported: state.supported === true, codes: state.codes, remember };
}

function TaxSection({ item, onUpdate, markBOChange, lockRate = false, lockOverrides = false }) {
  const { taxRates: allTaxRates, taxProfiles, venueDefaultTaxProfileId, menuCategories } = useStore();
  // 5.12.57: a US venue's tax words (its menu is called Tax; it has no VAT). UK words unchanged.
  const tw = activeTaxWords();
  const taxMenu = tw.us ? 'Tax' : 'Tax & VAT';
  const taxRates = liveVenueRatesOf(allTaxRates);

  const setTaxRate = (id) => {
    onUpdate({ taxRateId: id || null, tax_rate_id: id || null });
    markBOChange();
  };
  // v5.7.33: tax PROFILE override (dark — tills still charge via the legacy
  // rates below until the calculation cutover). Same dual-spelling patch
  // pattern as setTaxRate so both save paths carry it.
  const setTaxProfile = (id) => {
    onUpdate({ taxProfileId: id || null, tax_profile_id: id || null });
    markBOChange();
  };
  const setOverride = (orderType, rateId) => {
    const overrides = { ...(item.taxOverrides || {}), [orderType]: rateId || null };
    // Clean null overrides
    Object.keys(overrides).forEach(k => { if (!overrides[k]) delete overrides[k]; });
    onUpdate({ taxOverrides: overrides, tax_overrides: overrides });
    markBOChange();
  };

  // 5.12.160 (Peter, 30 Nov 2026, a Mozz site with tax profiles and no old style rates): the tab
  // said "This venue has no tax rates yet" and showed nothing, though the venue charges through its
  // profiles. Only a venue with NEITHER rates nor profiles gets that note; one with profiles only
  // shows what the product charges and its profile picker, without the old style rate boxes.
  const ratesOnly = (taxProfiles || []).filter(p => p.active !== false).length === 0;
  const hasRates = !!taxRates?.length;
  if (!hasRates && ratesOnly) return (
    <div style={{ padding:'20px 0', color:'var(--t4)', fontSize:15, textAlign:'center' }}>
      {NO_VENUE_RATES}.<br/>
      Go to <strong style={{ color:'var(--t2)' }}>{taxMenu}</strong> to set up this venue's rates first.
    </div>
  );

  // 27 Sep 2026 (the tax root cause port): a product with no rate is charged the venue's DEFAULT
  // rate (lib/tax.js resolveTaxRate, v5.5.857), on every till and path. "No tax" said the opposite.
  const venueDefault = taxRates.find(r => (r.isDefault || r.is_default) && r.active !== false);
  const noneOptionWords = (onProfiles) => (onProfiles
    ? 'None: follow the tax profile'
    : venueDefault ? `Venue default (${venueDefault.name})` : 'Venue default (none set: records no tax)');
  const copyNote = isSharedCopy(item);
  // 27 Sep 2026: a rate this product holds that is not one of this venue's live rates (another
  // venue's, or switched off) is shown as such, never silently as the first option.
  const notOffered = (id) => (id && !taxRates.some(r => r.id === id)
    ? <option value={id} disabled>Not one of this venue's live rates: pick one</option>
    : null);
  const rateOptions = taxRates.map(r => <option key={r.id} value={r.id}>{rateLabel(r)}</option>);

  const activeProfiles = (taxProfiles || []).filter(p => p.active !== false);
  // 5.12.99 (Peter, Mozz Sandy, 25 Nov 2026): the tab says what this product really charges,
  // by the engine's own order (lib/taxProfileWords.js), and every picker shows its rate.
  const onProfiles = venueRunsOnProfiles({ taxProfiles: activeProfiles, taxRates, venueDefaultProfileId: venueDefaultTaxProfileId, isMirror: isLegacyMirror });
  const catId = item.categoryId ?? item.cat ?? (Array.isArray(item.cats) && item.cats.length ? item.cats[0] : null);
  const category = (menuCategories || []).find(c => c.id === catId) || null;
  const ruleArgs = { item, category, taxRates, taxProfiles: activeProfiles, venueDefaultProfileId: venueDefaultTaxProfileId };
  const rule = taxRuleFor(ruleArgs);
  const followed = taxRuleFor({ ...ruleArgs, skipOwn: true });
  const ownProfile = rule.from === 'product' && rule.kind === 'profile';

  // Multi site menu: the rate and the order type overrides are locked separately, so a site that
  // keeps its own VAT by order type (Leeds and its 3 donuts) can still change it here (design 3.2).
  return (
    <div>
      <MsmLocked on={lockRate} label={tw.Tax}>
      {/* 5.12.99: what this product charges, in one line, before any picker. */}
      {activeProfiles.length > 0 && (
        <div style={{ marginBottom:14, padding:'9px 11px', borderRadius:9, background:'var(--bg3)', border:'1px solid var(--bdr)', fontSize:15, color:'var(--t2)', lineHeight:1.6 }}>
          <strong style={{ color:'var(--t1)' }}>This product charges:</strong> {taxRuleWords(rule)}
        </div>
      )}
      {/* The product's own tax profile. It comes before everything else on the product. */}
      {activeProfiles.length > 0 && (
        <div style={{ marginBottom:16 }}>
          <span style={{ fontSize:15, fontWeight:700, color:'var(--t3)', display:'block', marginBottom:5 }}>Tax profile (override)</span>
          <select value={item.taxProfileId || ''} onChange={e => setTaxProfile(e.target.value)}
            style={{ width:'100%', padding:'8px 11px', borderRadius:9, border:'1.5px solid var(--bdr2)', background:'var(--bg3)', color:'var(--t1)', fontSize:16, fontFamily:'inherit', outline:'none' }}>
            <option value="">{followed.kind === 'none' ? 'None of its own (no tax set anywhere)' : `None of its own: follows ${followed.label}`}</option>
            {activeProfiles.map(p => <option key={p.id} value={p.id}>{profileLabel(p)}</option>)}
          </select>
          <div style={{ fontSize:15, color:'var(--t4)', marginTop:5, lineHeight:1.6 }}>
            A profile picked here is what this product charges, before its category and the venue default. Profiles are made in {taxMenu} → Tax profiles.
          </div>
        </div>
      )}

      {/* 27 Sep 2026: a shared copy's tax is not this venue's own field (lib/shareCopy.js
          SHARED_OVERRIDABLE); the master's next edit writes its rate here again. */}
      {copyNote && (
        <div style={{ marginBottom:12, padding:'8px 11px', borderRadius:9, background:'var(--bg3)', border:'1px solid var(--bdr)', fontSize:15, color:'var(--t3)', lineHeight:1.6 }}>
          This is a shared product. Its tax rate follows the master at the venue that owns it: set it there. A change here is replaced by the master's next edit.
        </div>
      )}

      {!hasRates && (
        <div style={{ fontSize:15, color:'var(--t4)', lineHeight:1.6 }}>
          This venue charges through tax profiles only, so there are no old style rates to pick here.
        </div>
      )}
      {hasRates && (
      <div style={{ marginBottom:16 }}>
        <span style={{ fontSize:15, fontWeight:700, color:'var(--t3)', display:'block', marginBottom:5 }}>{onProfiles ? 'Old style rate' : 'Default tax rate'}</span>
        <select value={item.taxRateId || ''} onChange={e => setTaxRate(e.target.value)}
          style={{ width:'100%', padding:'8px 11px', borderRadius:9, border:'1.5px solid var(--bdr2)', background:'var(--bg3)', color:'var(--t1)', fontSize:16, fontFamily:'inherit', outline:'none' }}>
          <option value="">{noneOptionWords(onProfiles)}</option>{notOffered(item.taxRateId)}{rateOptions}
        </select>
        <div style={{ fontSize:15, color:'var(--t4)', marginTop:5, lineHeight:1.6 }}>
          {!onProfiles
            ? 'Applied to all order types unless overridden below.'
            : ownProfile
              ? 'Not used: this product has its own tax profile, which comes first.'
              : 'This venue charges through tax profiles. A rate picked here comes BEFORE the category and venue profiles, so leave it on None unless this product must not follow them.'}
        </div>
      </div>
      )}
      </MsmLocked>

      {/* Multi site menu (17 Oct 2026 verification): only the four keys publish writes are head
          office's (eat in, takeaway, delivery, bar tab); counter and drive thru stay the site's. */}
      {hasRates && (
      <div style={{ marginBottom:8 }}>
        <span style={{ fontSize:15, fontWeight:700, color:'var(--t3)', display:'block', marginBottom:8 }}>
          Per-order-type overrides
        </span>
        <div style={{ fontSize:15, color:'var(--t4)', marginBottom:10, lineHeight:1.6 }}>
          Override the tax rate for specific order types. {tw.us ? 'For example, set packaged food to go to Tax Exempt.' : 'Common UK use: set takeaway to Zero Rate for food items.'}{' '}
          Drive thru, {activeWord('collection')} and online {activeWord('collection')} use the {activeWord('takeaway')} override unless they have their own.
          {onProfiles && (
            <span style={{ display:'block', marginTop:6, color:'var(--t3)' }}>
              These boxes take old style rates only{ownProfile ? ', and are not used while this product has its own tax profile' : ''}. With tax profiles, a different tax for an order type is set inside the profile: {taxMenu} → Tax profiles → the line → Order types.
            </span>
          )}
        </div>
        {ORDER_TYPES_TAX.map(ot => (
          <MsmLocked key={ot} on={lockOverrides && OWNED_TAX_KEYS.includes(ot)} label={`${ORDER_TYPE_TAX_LABEL[ot] || 'Order type'} ${tw.tax}`}>
          <div style={{ display:'grid', gridTemplateColumns:'100px 1fr', gap:8, alignItems:'center', marginBottom:6 }}>
            <span style={{ fontSize:15, color:'var(--t2)', fontWeight:600 }}>{ORDER_TYPE_TAX_LABEL[ot] || ot}</span>
            <select value={item.taxOverrides?.[ot] || ''}
              onChange={e => setOverride(ot, e.target.value)}
              style={{ padding:'6px 10px', borderRadius:8, border:'1px solid var(--bdr)', background:'var(--bg)', color:'var(--t1)', fontSize:15, fontFamily:'inherit', outline:'none' }}>
              <option value="">Use default</option>
              {notOffered(item.taxOverrides?.[ot])}
              {rateOptions}
            </select>
            {ORDER_TYPE_TAX_NOTE[ot] && (
              <span style={{ gridColumn:'2', fontSize:15, color:'var(--t4)', lineHeight:1.5 }}>{ORDER_TYPE_TAX_NOTE[ot]}</span>
            )}
          </div>
          </MsmLocked>
        ))}
      </div>
      )}
    </div>
  );
}

// ── Shared ───────────────────────────────────────────────────────────────────
const inp = { background:'var(--bg)', border:'2px solid var(--bdr2)', borderRadius:12, padding:'10px 14px', minHeight:48, color:'var(--t1)', fontSize:17, fontFamily:'inherit', outline:'none', width:'100%', boxSizing:'border-box' };
const lbl = { fontSize:15, fontWeight:600, color:'var(--t2)', marginBottom:6, display:'block' };   // 5.12.241: new look
const COLOURS = ['#3b82f6','#e8a020','#22c55e','#a855f7','#ef4444','#22d3ee','#f97316','#ec4899','#10b981','#8b5cf6','#eab308','#78716c'];
const ICONS   = ['🍽','🥗','🍖','🍕','🍸','☕','🎂','🥤','🌿','🔥','❄️','⭐','🌮','🦞','🍜','🥩','🍤','🥚','🥐'];

// ── Root ─────────────────────────────────────────────────────────────────────
// A number box whose value is NOT recomputed from the model on every keystroke.
//
// The min/max pick boxes used to derive `value` from the saved number and blank
// themselves whenever that number matched one of the quick buttons. Typing "12"
// therefore went: "1" -> saves min 1 -> 1 is a quick button -> box blanks -> the
// "1" is gone. Any number starting 1 to 5 was impossible to enter, so a "Box of
// 12" could never be given a minimum of 12. Holding the typed text locally
// while focused fixes it; the model still owns the value everywhere else.
function PickNumBox({ value, min, max, onCommit, style, placeholder = 'N' }) {
  const [text, setText] = useState('');
  const [typing, setTyping] = useState(false);
  const shown = typing ? text : (value == null ? '' : String(value));
  return (
    <input
      type="number" min={min} max={max} style={style} placeholder={placeholder}
      value={shown}
      onFocus={() => { setTyping(true); setText(value == null ? '' : String(value)); }}
      onBlur={() => {
        setTyping(false);
        const n = parseInt(text, 10);
        // An empty or nonsense entry falls back to the smallest legal value
        // rather than silently keeping a number the operator just cleared.
        onCommit(Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : min);
      }}
      onChange={(e) => {
        setText(e.target.value);
        const n = parseInt(e.target.value, 10);
        // Commit as they type ONLY once the value is already in range, so the
        // rest of the editor stays live without fighting the keystrokes.
        if (Number.isFinite(n) && n >= min && n <= max) onCommit(n);
      }}
      onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
    />
  );
}

// 17 Oct 2026 (Multi site menu round 2, design 3.2): opens the Multi site menu from a lock note,
// only for people who may open it (null otherwise).
const MsmOpenCtx = createContext(null);

// ── Items that share a name (15 Dec 2026; lib/menuRules.js rule 12) ───────────
// Peter: "but i thought we couldnt have duplicate products in the first place". New ones cannot
// be made any more, but a site can already have some (Hot Chick & Twisted Burger's two "Hot Chick
// Miso Mayo" sub items). This notice lists each name with a button to open every item that has
// it, on the Items tab, so the venue renames one. It only reads: it never changes anything.
const SAME_NAME_SHOWN = 5;
// 19 Dec 2026 (second pass): Peter, "its still too cluttered theres only three items of the menu
// on the screen". The notice is now a small amber button in the tab row (SameNameButton); the
// list opens below the tabs only when it is pressed, and Hide closes it.
function SameNameButton({ groups, open, onToggle }) {
  return (
    <button type="button" data-testid="same-name-toggle" aria-expanded={open} onClick={onToggle}
      title={duplicateNameWords(groups)}
      style={{ margin:'0 4px', padding:'0 14px', height:44, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:700, borderRadius:8, display:'inline-flex', alignItems:'center', gap:6, flexShrink:0,
        border:'1px solid color-mix(in srgb, var(--amber, #F5A623) 45%, transparent)', background:'color-mix(in srgb, var(--amber, #F5A623) 12%, var(--bg1))', color:'var(--t1)' }}>
      <Icon name="warn" size={16} style={{ color:'var(--amber, #F5A623)' }} />
      {duplicateNameShortWords(groups)}
    </button>
  );
}

function SameNameNotice({ groups, onOpen, onClose }) {
  const [all, setAll] = useState(false);
  const managed = msmManagedState().ids;
  const anyManaged = groups.some((g) => g.items.some((x) => managed.has(x.id)));
  const shown = all ? groups : groups.slice(0, SAME_NAME_SHOWN);
  const btn = { minHeight:48, padding:'0 16px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', fontSize:17, fontWeight:700, background:'var(--bg1)', border:'1px solid color-mix(in srgb, var(--amber, #F5A623) 45%, transparent)', color:'var(--t1)' };
  return (
    <div role="status" data-testid="same-name-notice" style={{ padding:'4px 16px', background:'color-mix(in srgb, var(--amber, #F5A623) 12%, var(--bg1))', borderBottom:'1px solid color-mix(in srgb, var(--amber, #F5A623) 45%, transparent)', fontSize:17, color:'var(--t1)', flexShrink:0, maxHeight:'33vh', overflowY:'auto' }}>
      <div style={{ display:'flex', alignItems:'center', gap:8, position:'sticky', top:-4, zIndex:1, padding:'4px 0', background:'color-mix(in srgb, var(--amber, #F5A623) 12%, var(--bg1))' }}>
        <Icon name="warn" size={18} style={{ flexShrink:0, color:'var(--amber, #F5A623)' }} />
        <div style={{ flex:1, minWidth:0 }}>
          {duplicateNameWords(groups)}
          {anyManaged && ' An item your Multi site menu manages is renamed there.'}
        </div>
        <button type="button" onClick={onClose} style={{ ...btn, flexShrink:0 }}>Hide</button>
      </div>
      {shown.map((g) => (
        <div key={g.name.toLowerCase()} style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap', marginTop:8, paddingLeft:26 }}>
          <span style={{ fontWeight:700 }}>“{g.name}”</span>
          {g.items.map((x, i) => {
            const sameKind = g.items.filter((y) => y.kind === x.kind).length > 1;
            const label = `Open ${x.kind}${sameKind ? ` ${g.items.filter((y, j) => y.kind === x.kind && j <= i).length}` : ''}`;
            return <button key={x.id} type="button" style={btn} onClick={() => onOpen(x.id)}>{label}</button>;
          })}
        </div>
      ))}
      {groups.length > SAME_NAME_SHOWN && (
        <button type="button" onClick={() => setAll((v) => !v)} style={{ ...btn, marginTop:8, marginBottom:4, marginLeft:26, background:'none', border:'none', color:'var(--acc)', textDecoration:'underline', padding:0 }}>
          {all ? 'Show fewer' : `Show all ${groups.length} names`}
        </button>
      )}
    </div>
  );
}

// 19 Dec 2026: a long note in the Items list shows one line, cut off with "…", and opens in place.
function OneLineNote({ text }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  return (
    <div style={{ padding:'4px 12px', borderBottom:'1px solid var(--bdr)', fontSize:15, color:'var(--t3)', flexShrink:0, display:'flex', alignItems:'center', gap:10 }}>
      <span style={{ flex:1, minWidth:0, ...(open ? { whiteSpace:'normal' } : { whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }) }}>{text}</span>
      <button type="button" aria-expanded={open} onClick={() => setOpen((v) => !v)} style={{ flexShrink:0, minHeight:40, padding:'0 12px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:700, background:'var(--bg1)', border:'1px solid var(--bdr)', color:'var(--t2)' }}>
        {open ? 'Less' : 'More'}
      </button>
    </div>
  );
}

export default function MenuManager({ setSection = null, canOpen = null } = {}) {
  const [tab, setTab] = useState('menu');
  const openMsm = setSection && typeof canOpen === 'function' && canOpen('multi-site-menu') ? () => setSection('multi-site-menu') : null;
  const [importOpen, setImportOpen] = useState(false);
  const { menus, menuItems } = useStore();
  // 15 Dec 2026: names more than one live item has here, and the item the notice asked to open
  // (n counts the Opens, so the same item can be opened again).
  const sameNames = useMemo(() => duplicateNameGroups(menuItems), [menuItems]);
  const [openItem, setOpenItem] = useState(null);
  const [namesOpen, setNamesOpen] = useState(false);
  const openFromNotice = useCallback((id) => { setTab('items'); setOpenItem((o) => ({ id, n: (o?.n || 0) + 1 })); }, []);
  const defaultMenuId = menus?.[0]?.id;
  // 17 Oct 2026 (Multi site menu, design 1.8): how many of this venue's products head office
  // manages. 0 (no banner) for every company that is not switched on.
  const [msmManaged, setMsmManagedCount] = useState(() => msmManagedState().ids.size);
  useEffect(() => subscribeMsmManaged((st) => setMsmManagedCount(st.ids.size)), []);
  return (
    <div className="bo-workspace" style={{ display:'flex', flexDirection:'column', height:'100%', overflow:'hidden' }}>
      {msmManaged > 0 && (
        <div role="status" style={{ padding:'8px 16px', background:'var(--blu-d, var(--bg2))', borderBottom:'1px solid var(--bdr)', fontSize:16, color:'var(--t2)', flexShrink:0 }}>
          <Icon name="lock" size={13} style={{ display:'inline-block', verticalAlign:'-2px', marginRight:4 }} />{msmManaged} product{msmManaged === 1 ? ' here is' : 's here are'} managed by your Multi site menu (Multi site menu). Their names, prices, categories, {activeTaxWords().tax}, photos and option groups are set there and show read only here. Button {activeWord('colour')}, order, print {activeWord('centre')}, timed menu prices, 86, cooking preferences and recipes stay yours.
          {openMsm && <> <button type="button" onClick={openMsm} style={{ background:'none', border:'none', padding:0, color:'var(--acc)', cursor:'pointer', fontFamily:'inherit', fontSize:17, fontWeight:700, textDecoration:'underline' }}>Open the Multi site menu</button></>}
        </div>
      )}
      <nav style={{ display:'flex', borderBottom:'1px solid var(--bdr)', background:'var(--bg1)', flexShrink:0, alignItems:'center' }}>
        {[['menu','utensils','Menus'],['quick','bolt','Quick Screen'],['items','clipboard','Items'],['modifiers',null,'⊕ Modifier groups'],['instructions','note','Instruction groups']].map(([id,icon,label])=>(
          <button key={id} onClick={()=>{ setTab(id); setOpenItem((o) => (o?.id ? { id: null, n: o.n } : o)); }} style={{ padding:'0 22px', height:56, cursor:'pointer', fontFamily:'inherit', border:'none', borderBottom:`3px solid ${tab===id?'var(--acc)':'transparent'}`, background:'transparent', color:tab===id?'var(--t1)':'var(--t3)', fontSize:17, fontWeight:tab===id?800:600, display:'inline-flex', alignItems:'center', gap:8 }}>{icon && <Icon name={icon} size={18} />}
            {label}
          </button>
        ))}
        <div style={{ flex:1 }} />
        {sameNames.length > 0 && <SameNameButton groups={sameNames} open={namesOpen} onToggle={() => setNamesOpen((v) => !v)} />}
        <button
          onClick={()=>setImportOpen(true)}
          title="Drop a menu file, AI builds it"
          style={{ margin:'0 12px', padding:'0 18px', height:44, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:700, border:'1px solid var(--acc-b)', borderRadius:8, background:'var(--acc-d)', color:'var(--acc)' }}>
          ↗ Import menu
        </button>
      </nav>
      {sameNames.length > 0 && namesOpen && <SameNameNotice groups={sameNames} onOpen={openFromNotice} onClose={() => setNamesOpen(false)} />}
      <MsmOpenCtx.Provider value={openMsm}>
      <div style={{ flex:1, overflow:'hidden' }}>
        {tab==='menu'         && <MenuTab />}
        {tab==='quick'        && <QuickScreenManager />}
        {tab==='items'        && <ItemsLibrary key={openItem?.n || 0} openItem={openItem} />}
        {tab==='modifiers'    && <ModifiersTab />}
        {tab==='instructions' && <InstructionsTab />}
      </div>
      </MsmOpenCtx.Provider>
      {importOpen && (
        <MenuImportModal
          menuId={defaultMenuId}
          onClose={()=>setImportOpen(false)}
        />
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// MENU TAB
// ═══════════════════════════════════════════════════════════════════════════
function MenuTab() {
  const { menuCategories, menuItems, menus, addMenu, updateMenu, removeMenu, addCategory, updateCategory, removeCategory,
          addMenuItem, updateMenuItem, archiveMenuItem, eightySixIds, toggle86,
          markBOChange, showToast, modifierGroupDefs } = useStore();
  // 5.12.130: the menus the Multi site menu uses here arrive after this screen opens; draw again
  // when they do, so the lock on a managed menu shows at once.
  const [, setMsmMenusTick] = useState(0);
  useEffect(() => subscribeMsmManaged(() => setMsmMenusTick((n) => n + 1)), []);

  const [selMenuId, setSelMenuId] = useState(menus?.[0]?.id||'menu-1');
  // v5.5.955 — THE PHANTOM 'menu-1'. If Menu manager mounts before menus finish
  // loading, selMenuId froze on the hardcoded fallback (an id that exists nowhere)
  // and NEVER healed — every category created after that carried menuId 'menu-1'
  // and died on menu_categories_menu_id_fkey (silently pre-v951; the banner caught
  // it twice tonight). Snap to the first real menu the moment the list arrives, and
  // whenever the selected menu stops existing (e.g. deleted on another device).
  useEffect(() => {
    if (menus?.length && !menus.some(m => m.id === selMenuId)) setSelMenuId(menus[0].id);
  }, [menus, selMenuId]);
  const [addingMenu, setAddingMenu]   = useState(false);
  const [editingMenuId, setEditingMenuId] = useState(null); // v4.6.4: which menu's settings panel is open
  const [newMenuName, setNewMenuName] = useState('');
  const [selCatId, setSelCatId]   = useState(null);
  const [selItemId, setSelItemId] = useState(null);
  const [editingCat, setEditingCat] = useState(null);
  const [movingCatId, setMovingCatId] = useState(null);
  const [addingCat, setAddingCat]   = useState(false);
  // v5.5.815: category find-as-you-type + collapse/expand of parent groups.
  // Collapsed state is per venue on this device (a view preference, not data).
  const [catFilter, setCatFilter]   = useState('');
  const [collapsed, setCollapsed]   = useState(() => {
    try { const v = JSON.parse(localStorage.getItem(`rpos-cat-collapsed:${tabVenue() || 'default'}`) || '[]'); return new Set(Array.isArray(v) ? v : []); }
    catch { return new Set(); }
  });
  const toggleCollapsed = (id) => setCollapsed(prev => {
    const next = new Set(prev);
    next.has(id) ? next.delete(id) : next.add(id);
    try { localStorage.setItem(`rpos-cat-collapsed:${tabVenue() || 'default'}`, JSON.stringify([...next])); } catch {}
    return next;
  });
  // v4.7.5: cats↔menus join data, loaded on mount, mutated locally on link/unlink
  const [categoryLinks, setCategoryLinks] = useState([]);
  const [showLinkPicker, setShowLinkPicker] = useState(false);
  useEffect(() => {
    let alive = true;
    (async () => {
      const { data } = await fetchMenuCategoryLinks();
      if (!alive) return;
      setCategoryLinks(data || []);
    })();
    return () => { alive = false; };
  }, []);
  const handleLinkCat = async (catId) => {
    if (!selMenuId || !catId) return;
    if ((categoryLinks||[]).some(l => l.menu_id === selMenuId && l.category_id === catId)) {
      setShowLinkPicker(false); return;
    }
    const result = await linkCategoryToMenu(selMenuId, catId, menuCategories.length);
    reportSave('menu category link', result.ok ? null : (result.error || new Error('Link failed')));
    if (result.ok) {
      setCategoryLinks(prev => [...prev, { menu_id: selMenuId, category_id: catId, sort_order: menuCategories.length }]);
      const cat = menuCategories.find(c => c.id === catId);
      // v5.8.73: a category that was on no menu makes this menu its home too (and its sub
      // categories that had none), so it belongs to this menu and not to every menu.
      if (cat && !cat.menuId) {
        updateCategory(cat.id, { menuId: selMenuId });
        for (const sub of menuCategories) if (sub.parentId === cat.id && !sub.menuId) updateCategory(sub.id, { menuId: selMenuId });
      }
      showToast(`"${cat?.label || 'Category'}" linked to this menu`, 'success');
      markBOChange();
    } else {
      showToast(`Couldn't link: ${result.error?.message || 'unknown error'}`, 'error');
    }
    setShowLinkPicker(false);
  };
  const handleUnlinkCat = async (catId) => {
    const cat = menuCategories.find(c => c.id === catId);
    if (!confirm(`Unlink "${cat?.label || 'category'}" from this menu? Items in this category will stop showing on this menu.`)) return;
    const result = await unlinkCategoryFromMenu(selMenuId, catId);
    reportSave('menu category link', result.ok ? null : (result.error || new Error('Unlink failed')));
    if (result.ok) {
      setCategoryLinks(prev => prev.filter(l => !(l.menu_id === selMenuId && l.category_id === catId)));
      showToast(`"${cat?.label || 'Category'}" unlinked`, 'info');
      markBOChange();
    } else {
      showToast(`Couldn't unlink: ${result.error?.message || 'unknown error'}`, 'error');
    }
  };
  const [catForm, setCatForm]       = useState({ label:'', icon:'🍽', color:'#3b82f6', parentId:'' });
  const [dragCatId, setDragCatId]   = useState(null);
  const [overCatId, setOverCatId]   = useState(null);
  const [dragItemId, setDragItemId] = useState(null);
  const [overItemId, setOverItemId] = useState(null);
  const [expandedParentId, setExpandedParentId] = useState(null); // variant expand
  const [search, setSearch]         = useState('');
  const [viewMode, setViewMode]     = useState('grid'); // 'grid' | 'list'
  const [showAddPanel, setShowAddPanel] = useState(false);
  const [addSearch, setAddSearch]     = useState('');

  // v4.7.5: roots include cats whose menu_id matches selMenuId OR which appear in
  // categoryLinks for selMenuId. This is what makes "linked categories" work.
  const linkedCatIdsForMenu = useMemo(() => {
    return new Set((categoryLinks||[]).filter(l => l.menu_id === selMenuId).map(l => l.category_id));
  }, [categoryLinks, selMenuId]);
  // v5.5.950: label tiebreak — sortOrder ties must never shuffle between renders/loads.
  // v5.8.73: the tills' membership rule (lib/menuMembership.js). A category on NO menu used to be
  // listed under EVERY menu here (Coffee Boy Barnsley: a shared Coffee category showed on a new
  // test menu too), while tills with a menu picked never showed it. Those are listed separately
  // (categoriesOnNoMenu) so they are never lost. With no menu picked, everything shows as before.
  // 5.12.167: each menu keeps its own order of its top categories (lib/menuCategoryOrder.js).
  const roots     = useMemo(()=>sortCategoriesForMenu(menuCategories.filter(c=>!c.parentId&&!c.isSpecial&&categoryVisibleInMenu(c, selMenuId, linkedCatIdsForMenu)), menuById(menus, selMenuId)),[menuCategories,selMenuId,linkedCatIdsForMenu,menus]);
  // Put the top categories of the menu picked in this order: that menu only, never the others.
  const setMenuOrder = useCallback((ids) => {
    if (!menuById(menus, selMenuId)) return false;
    updateMenu(selMenuId, { categoryOrder: ids });
    markBOChange();
    return true;
  },[menus, selMenuId, updateMenu, markBOChange]);
  const selCat    = menuCategories.find(c=>c.id===selCatId);
  const selItem   = menuItems.find(i=>i.id===selItemId);

  // Items to show in grid — only orderable items (not sub-items, not archived)
  const gridItems = useMemo(()=>{
    if (!selCatId) return [];
    const subs  = menuCategories.filter(c=>c.parentId===selCatId).map(c=>c.id);
    const inCat = i => i.cat===selCatId || subs.includes(i.cat) || (i.cats||[]).includes(selCatId) || (i.cats||[]).some(c=>subs.includes(c));
    return menuItems
      .filter(i=>!i.archived && !isOptionOnlyItem(i) && !i.parentId && inCat(i))
      .sort(compareMenuItems);   // v5.11.111: position, then creation order, the one rule every screen uses
  },[selCatId, menuCategories, menuItems]);

  // Spacers stored as [{id, sortOrder}] on selCat.spacerSlots
  // Merged with gridItems by sortOrder — fully draggable via sortOrder updates
  const gridWithSpacers = useMemo(() => {
    if (!selCat) return gridItems;
    const spacers = (selCat.spacerSlots || []).map(s =>
      typeof s === 'object' ? s : { id: `spacer-${s}`, sortOrder: s }
    );
    if (!spacers.length) return gridItems;
    const all = [
      ...gridItems.map(i => ({ ...i, _spacer: false })),
      ...spacers.map(s => ({ ...s, _spacer: true })),
    ].sort(compareMenuItems);
    return all;
  }, [gridItems, selCat]);

  const addSpacer = () => {
    if (!selCat) return;
    const maxSort = Math.max(...gridWithSpacers.map(i => i.sortOrder ?? 0), 0);
    const existing = selCat.spacerSlots || [];
    const newSpacer = { id: `spacer-${Date.now()}`, sortOrder: maxSort + 1 };
    updateCategory(selCat.id, { spacerSlots: [...existing, newSpacer] });
    markBOChange();
  };

  const removeSpacer = (spacerId) => {
    if (!selCat) return;
    const existing = selCat.spacerSlots || [];
    updateCategory(selCat.id, { spacerSlots: existing.filter(s => (s.id || s) !== spacerId) });
    markBOChange();
  };

  // Unified reorder — handles dragging items AND spacers in the same grid
  const reorderGrid = useCallback((dragId, targetId) => {
    if (!dragId || dragId === targetId) return;
    const all = gridWithSpacers;
    const dragIdx = all.findIndex(i => i.id === dragId);
    const targetIdx = all.findIndex(i => i.id === targetId);
    if (dragIdx === -1 || targetIdx === -1) return;
    // Build new order
    const without = all.filter(i => i.id !== dragId);
    const newTargetIdx = without.findIndex(i => i.id === targetId);
    const insertAt = dragIdx < targetIdx ? newTargetIdx + 1 : newTargetIdx;
    const reordered = [...without.slice(0, insertAt), all[dragIdx], ...without.slice(insertAt)];
    // Assign new sortOrders sequentially
    reordered.forEach((item, idx) => {
      if (!item) return;
      if (item._spacer) return; // spacers updated below
      if ((item.sortOrder ?? 999) !== idx) updateMenuItem(item.id, { sortOrder: idx });
    });
    // Update spacers with new sort orders
    const newSpacers = reordered
      .map((item, idx) => item._spacer ? { id: item.id, sortOrder: idx } : null)
      .filter(Boolean);
    if (selCat) {
      updateCategory(selCat.id, { spacerSlots: newSpacers });
    }
    markBOChange();
    showToast('Order updated','success');
  }, [gridWithSpacers, updateMenuItem, updateCategory, selCat, markBOChange, showToast]);

  const searchResults = useMemo(()=>{
    if (!search.trim()) return [];
    const q = search.toLowerCase();
    return menuItems.filter(i=>!i.archived&&i.type!=='subitem'&&((i.menuName||i.name||'').toLowerCase().includes(q)||(i.description||'').toLowerCase().includes(q))).sort(compareMenuItems);
  },[search, menuItems]);

  const displayItems = search.trim() ? searchResults : gridItems;

  // ── Category drag: same level = reorder, cross level = nest ──────────────
  const onCatDrop = useCallback((e, targetId) => {
    e.preventDefault();
    e.stopPropagation();   // v5.5.956: a row drop must not ALSO fire the container's catch-all
    if (!dragCatId || dragCatId===targetId) { setDragCatId(null); setOverCatId(null); return; }
    const dragged = menuCategories.find(c=>c.id===dragCatId);
    const target  = menuCategories.find(c=>c.id===targetId);
    if (!dragged) { setDragCatId(null); setOverCatId(null); return; }
    // ONLY reorder within the same parent level — no cross-level nesting via drag
    // (Use the ↕ Move button per category to change parent/nesting)
    // v5.5.956: 'end' = the container catch-all — send to the END of the dragged
    // item's OWN level (dropping below the list / in a gap used to just snap back).
    const isEnd = targetId==='end';
    // 5.12.167: a top category moves on the menu picked only (its own order, menus.category_order).
    if (!dragged.parentId && (isEnd || !target?.parentId) && menuById(menus, selMenuId)) {
      const list = roots.filter(c=>c.id!==dragCatId);
      const fromIdx = roots.findIndex(c=>c.id===dragCatId);
      const toIdx   = roots.findIndex(c=>c.id===targetId);
      let ti = isEnd ? list.length : list.findIndex(c=>c.id===targetId);
      if (ti < 0) ti = list.length;
      if (!isEnd && fromIdx < toIdx) ti += 1;
      setMenuOrder([...list.slice(0,ti), dragged, ...list.slice(ti)].map(c=>c.id));
      showToast(isEnd ? `${dragged.label} → end of this menu` : 'Reordered on this menu','success');
      setDragCatId(null); setOverCatId(null);
      return;
    }
    if (isEnd || dragged.parentId===target?.parentId) {
      const level = dragged.parentId ?? null;
      const siblings = menuCategories.filter(c=>(c.parentId??null)===level)
        .sort((a,b)=>((a.sortOrder||0)-(b.sortOrder||0)) || String(a.label||'').localeCompare(String(b.label||'')));
      const without  = siblings.filter(c=>c.id!==dragCatId);
      // v5.5.950: DIRECTION-AWARE drop. Insert-before-target meant dragging DOWN landed
      // one slot above where you dropped — and moving onto the next-door neighbour did
      // nothing at all ("keeps not letting them go where I want"). Dragging downward now
      // lands AFTER the row you drop on; upward stays before it.
      const fromIdx = siblings.findIndex(c=>c.id===dragCatId);
      const toIdx   = siblings.findIndex(c=>c.id===targetId);
      let ti        = isEnd ? without.length : without.findIndex(c=>c.id===targetId);
      if (!isEnd && fromIdx < toIdx) ti += 1;
      const reordered = [...without.slice(0,ti), dragged, ...without.slice(ti)];
      // Renumber the WHOLE level 0..n — also heals legacy duplicate sortOrders on this
      // level, which were what let the order shuffle between page loads.
      reordered.forEach((c,i)=>{ if((c.sortOrder??-1)!==i) updateCategory(c.id,{sortOrder:i}); });
      markBOChange(); showToast(isEnd ? `${dragged.label} → end of its level` : 'Reordered','success');
    } else {
      // v5.5.956: never refuse SILENTLY — the invisible no-op read as "snapped back".
      showToast('Drag reorders within the same level, use the ↕ Move button to change parent', 'info');
    }
    setDragCatId(null); setOverCatId(null);
  },[dragCatId, menuCategories, updateCategory, markBOChange, showToast, menus, selMenuId, roots, setMenuOrder]);

  // 5.12.164 (Peter, 30 Nov 2026, Sandy's Catering menu: "I am trying to drag catering packages
  // above sourdough pizza and it just wont go"): a drag dropped in Safari can land on the list
  // itself (end of the level) instead of the row. Up and down arrows move a category one place
  // among the categories SHOWN on this menu, whatever the browser does with a drag.
  const moveCatStep = useCallback((catId, dir, shown) => {
    const cat = menuCategories.find(c=>c.id===catId);
    if (!cat) return;
    const at = shown.findIndex(c=>c.id===catId);
    const next = shown[at + dir];
    if (at < 0 || !next) return;
    const level = cat.parentId ?? null;
    // 5.12.167: a top category moves on the menu picked only.
    const perMenu = !level && menuById(menus, selMenuId);
    const siblings = perMenu ? roots : menuCategories.filter(c=>(c.parentId??null)===level)
      .sort((a,b)=>((a.sortOrder||0)-(b.sortOrder||0)) || String(a.label||'').localeCompare(String(b.label||'')));
    const without = siblings.filter(c=>c.id!==catId);
    let ti = without.findIndex(c=>c.id===next.id);
    if (dir > 0) ti += 1;
    const reordered = [...without.slice(0,ti), cat, ...without.slice(ti)];
    if (perMenu) { setMenuOrder(reordered.map(c=>c.id)); return; }
    reordered.forEach((c,i)=>{ if((c.sortOrder??-1)!==i) updateCategory(c.id,{sortOrder:i}); });
    markBOChange();
  },[menuCategories, updateCategory, markBOChange, menus, selMenuId, roots, setMenuOrder]);

  // ── Item drag: reorder in grid ────────────────────────────────────────────
  const onItemDrop = useCallback((e, targetId)=>{
    e.preventDefault();
    if (!dragItemId||dragItemId===targetId) { setDragItemId(null); setOverItemId(null); return; }
    const items   = displayItems.filter(i=>!i._isChild);
    const without = items.filter(i=>i.id!==dragItemId);
    const ti      = without.findIndex(i=>i.id===targetId);
    const reordered=[...without.slice(0,ti), items.find(i=>i.id===dragItemId), ...without.slice(ti)];
    reordered.forEach((item,idx)=>{ if(item&&(item.sortOrder??999)!==idx) updateMenuItem(item.id,{sortOrder:idx}); });
    markBOChange(); showToast('Order updated, reflects on POS instantly','success');
    setDragItemId(null); setOverItemId(null);
  },[dragItemId, displayItems, updateMenuItem, markBOChange, showToast]);

  const addItem = (type='simple')=>{
    // v5.5.949: auto-pick a free name. "+ Item" always minted a literal "New item",
    // so ONE un-renamed (or later-renamed-back) "New item" anywhere in the menu made
    // the button dead-end with an alert and no way to type a name — naming happens
    // AFTER creation in this flow. Now it mints "New item 2", "New item 3", …
    const freshName = (() => { let n='New item', i=2; while (findDuplicateProductName(menuItems, n)) n=`New item ${i++}`; return n; })();
    const created = addMenuItem({ name:freshName, menuName:freshName, receiptName:freshName, kitchenName:freshName,
      type, cat:selCatId||undefined, allergens:[],
      pricing:{base:0,dineIn:null,takeaway:null,collection:null,delivery:null,driveThru:null},
      assignedModifierGroups:[], assignedInstructionGroups:[], cats:[], });
    if (!created) { window.alert(nameTakenWords(freshName, findDuplicateProductName(useStore.getState().menuItems, freshName))); return; }
    markBOChange();
    setTimeout(()=>{ const id=useStore.getState().menuItems.slice(-1)[0]?.id; if(id) setSelItemId(id); },30);
  };

  const saveNewCat = ()=>{
    if (!catForm.label.trim()) return;
    // v5.5.950: number within the SIBLING level (max+1), not the global category count —
    // the global counter minted sortOrders that collided across levels and left ties.
    const _sibs = menuCategories.filter(c => (c.parentId||null) === (catForm.parentId||null));
    // v5.5.955: NEVER stamp a menu id that isn't a real menu (the phantom 'menu-1'
    // race). v5.5.958: and if the venue has NO menu at all, create "Main menu"
    // loudly rather than minting menu-less categories — the serialised write chain
    // lands the menu row before the category (FK-safe).
    let _menuId = (menus||[]).some(m=>m.id===selMenuId) ? selMenuId : ((menus||[])[0]?.id || null);
    if (!_menuId) {
      const created = addMenu({ name: 'Main menu', isActive: true, isDefault: true });
      _menuId = created?.id || null;
      if (_menuId) { setSelMenuId(_menuId); showToast('This venue had no menu, created "Main menu" for you', 'success'); }
    }
    // 5.12.145: never a second category of the same name in the same place.
    const _twin = siteCategoryAddWords(menuCategories, catForm.label, catForm.parentId || null);
    if (_twin) { showToast(_twin, 'error'); return; }
    addCategory({ menuId:_menuId, ...catForm, parentId:catForm.parentId||null, sortOrder: _sibs.length ? Math.max(..._sibs.map(c=>c.sortOrder||0)) + 1 : 0 });
    markBOChange(); showToast(`"${catForm.label}" added`,'success');
    setCatForm({label:'',icon:'🍽',color:'#3b82f6',parentId:''}); setAddingCat(false);
  };

  const selMenu = (menus||[]).find(m=>m.id===selMenuId);

  return (
    <div style={{ display:'flex', height:'100%', overflow:'hidden' }}>

      {/* ── PANEL 0: Menu selector ─────────────────────────────────────── */}
      {/* 5.12.241: hidden while an item is open, so the item grid keeps its room; back when the item closes. */}
      <div style={{ width:250, borderRight:'1px solid var(--bdr)', display: selItem ? 'none' : 'flex', flexDirection:'column', overflow:'hidden', background:'var(--bg2)', flexShrink:0 }}>
        <div style={{ padding:'8px 10px', borderBottom:'1px solid var(--bdr)', display:'flex', alignItems:'center', gap:6, flexShrink:0 }}>
          <span style={{ fontSize:17, fontWeight:700, color:'var(--t1)', flex:1 }}>Menus</span>
          <button onClick={()=>{setAddingMenu(true);setNewMenuName('');}}
            style={{ width:40,height:40,borderRadius:10,cursor:'pointer',background:'var(--acc)',border:'none',color:'#0b0c10',fontSize:15,fontWeight:700,display:'flex',alignItems:'center',justifyContent:'center' }}>+</button>
        </div>

        {/* Inline new menu form */}
        {addingMenu && (
          <div style={{ padding:'8px', borderBottom:'1px solid var(--bdr)', background:'var(--bg1)', flexShrink:0 }}>
            <input autoFocus value={newMenuName} onChange={e=>setNewMenuName(e.target.value)}
              onKeyDown={e=>{
                if (e.key==='Enter' && newMenuName.trim()) {
                  const newId=`menu-${Date.now()}`;
                  addMenu({ id:newId, name:newMenuName.trim(), description:'', scope:'local', assignedProfiles:[], isDefault:false, isActive:true });
                  setSelMenuId(newId); setSelCatId(null);
                  markBOChange(); showToast(`"${newMenuName.trim()}" created`,'success');
                  setAddingMenu(false); setNewMenuName('');
                }
                if (e.key==='Escape') { setAddingMenu(false); setNewMenuName(''); }
              }}
              placeholder="Menu name…"
              style={{ ...inp, fontSize:15, marginBottom:6 }}/>
            <div style={{ display:'flex', gap:5 }}>
              <button onClick={()=>{
                  if (!newMenuName.trim()) return;
                  const newId=`menu-${Date.now()}`;
                  addMenu({ id:newId, name:newMenuName.trim(), description:'', scope:'local', assignedProfiles:[], isDefault:false, isActive:true });
                  setSelMenuId(newId); setSelCatId(null);
                  markBOChange(); showToast(`"${newMenuName.trim()}" created`,'success');
                  setAddingMenu(false); setNewMenuName('');
                }}
                disabled={!newMenuName.trim()}
                style={{ flex:1,padding:'5px',borderRadius:7,cursor:'pointer',fontFamily:'inherit',background:'var(--acc)',border:'none',color:'#0b0c10',fontSize:15,fontWeight:700,opacity:newMenuName.trim()?1:.4 }}>
                Create
              </button>
              <button onClick={()=>{setAddingMenu(false);setNewMenuName('');}}
                style={{ padding:'5px 8px',borderRadius:7,cursor:'pointer',fontFamily:'inherit',background:'var(--bg3)',border:'1px solid var(--bdr)',color:'var(--t3)',fontSize:15 }}>
                Cancel
              </button>
            </div>
          </div>
        )}

        <div style={{ flex:1, overflowY:'auto', padding:'6px' }}>
          {(menus||[]).map(m=>{
            const sched = m.schedule || null;
            const days = sched?.days || [1,2,3,4,5,6,7];
            const from = sched?.from || '09:00';
            const to   = sched?.to   || '23:59';
            const isEditing = editingMenuId === m.id;
            const dayLabels = ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'];
            return (
              <div key={m.id}>
                {/* mm-catrow gives the menu card the same hover-reveal behaviour
                    as the category rows (handoff marker 1). */}
                <div className="mm-catrow" style={{ position:'relative', display:'flex', flexWrap:'wrap', alignItems:'center', gap:4, marginBottom:4,
                  borderRadius:9, border:`1.5px solid ${selMenuId===m.id?'var(--acc)':'var(--bdr)'}`,
                  background:selMenuId===m.id?'var(--acc-d)':'var(--bg1)', transition:'all .1s' }}>
                  <button onClick={()=>{ setSelMenuId(m.id); setSelCatId(null); }}
                    style={{ flex:1, minWidth:0, display:'flex', flexDirection:'column', padding:'9px 10px', cursor:'pointer', fontFamily:'inherit', textAlign:'left', border:'none', background:'transparent' }}>
                    <div title={m.name} style={{ fontSize:17, fontWeight:700, color:selMenuId===m.id?'var(--acc)':'var(--t1)', whiteSpace:'normal', overflowWrap:'anywhere', lineHeight:1.25 }}>
                      {(m.isDefault ?? m.is_default)?'★ ':''}{m.name}
                      {sched && <span style={{ marginLeft:4, fontSize:15, color:'var(--t4)', display:'inline-flex', verticalAlign:'middle' }}><Icon name="clock" size={10} /></span>}
                    </div>
                    <div style={{ fontSize:15, color:'var(--t4)', marginTop:2 }}>
                      {sched ? `${sched.days?.length||7}d · ${sched.from} to ${sched.to}` : 'Always active'}
                    </div>
                  </button>
                  {selMenuId===m.id && (<span className="mm-acts" style={{ flexBasis:'100%', display:'flex', flexWrap:'wrap', gap:6, padding:'0 10px 10px' }}>
                    <button onClick={()=>{ setEditingMenuId(isEditing ? null : m.id); }}
                      title="Edit menu settings"
                      style={{ minWidth:40,minHeight:40,borderRadius:8,border:'1px solid var(--bdr)',background:isEditing?'var(--acc-d)':'var(--bg1)',color:isEditing?'var(--acc)':'var(--t3)',cursor:'pointer',fontSize:17,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>✎</button>
                    {/* 5.12.130: a menu the Multi site menu uses here cannot be deleted at the site
                        (it says so, and where to change it). */}
                    {msmManagedMenuRole(m.id) && (
                      <span data-testid="menu-managed-lock" title={msmMenuDeleteWords(m.id)}
                        style={{ minHeight:40,padding:'0 12px',borderRadius:8,border:'1px solid var(--bdr)',background:'var(--bg1)',color:'var(--t3)',fontSize:15,fontWeight:700,display:'flex',alignItems:'center',flexShrink:0,cursor:'help' }}>
                        {msmManagedMenuRole(m.id) === 'main' ? 'Main, managed' : 'Managed'}
                      </span>
                    )}
                    {!(m.isDefault ?? m.is_default) && !msmManagedMenuRole(m.id) && (
                      <button className="mm-del" onClick={()=>{
                          if (!confirm(`Delete "${m.name}"? This won't delete its categories or items.`)) return;
                          if (selMenuId===m.id && menus.length>1) setSelMenuId(menus.find(x=>x.id!==m.id).id);
                          if (editingMenuId===m.id) setEditingMenuId(null);
                          removeMenu(m.id); markBOChange(); showToast(`"${m.name}" deleted`,'info');
                        }}
                        title="Delete menu"
                        style={{ minWidth:40,minHeight:40,borderRadius:8,border:'1px solid var(--bdr)',background:'var(--bg1)',color:'var(--t3)',cursor:'pointer',fontSize:17,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>
                        ×
                      </button>
                    )}
                  </span>)}
                </div>
                {isEditing && (
                  <div style={{ padding:8, marginBottom:4, background:'var(--bg1)', border:'1px solid var(--bdr)', borderRadius:8, fontSize:15 }}>
                    {/* 5.12.121: rename this menu (MenuNameBox.jsx, rules in lib/menuRename.js). */}
                    <MenuNameBox menu={m} />
                    <div style={{ fontSize:15, fontWeight:700, color:'var(--t3)', marginBottom:6 }}>Schedule</div>
                    <div style={{ display:'flex', gap:3, flexWrap:'wrap', marginBottom:8 }}>
                      {dayLabels.map((lab, i) => {
                        const dayNum = i + 1;
                        const on = days.includes(dayNum);
                        return (
                          <button key={dayNum} onClick={()=>{
                            const next = on ? days.filter(d=>d!==dayNum) : [...days, dayNum].sort();
                            updateMenu(m.id, { schedule: { days: next, from, to } });
                            markBOChange();
                          }}
                            style={{ padding:'3px 7px', fontSize:15, fontWeight:600, borderRadius:4,
                              background: on ? 'var(--acc-d)' : 'var(--bg3)',
                              color: on ? 'var(--acc)' : 'var(--t3)',
                              border: '1px solid ' + (on ? 'var(--acc)' : 'var(--bdr)'),
                              cursor:'pointer' }}>{lab}</button>
                        );
                      })}
                    </div>
                    <div style={{ display:'flex', gap:5, alignItems:'center', marginBottom:8 }}>
                      <input type="time" value={from} onChange={e=>{ updateMenu(m.id, { schedule: { days, from: e.target.value, to } }); markBOChange(); }}
                        style={{ ...inp, fontSize:15, padding:'4px 6px', flex:1 }}/>
                      <span style={{ color:'var(--t3)' }}>to</span>
                      <input type="time" value={to} onChange={e=>{ updateMenu(m.id, { schedule: { days, from, to: e.target.value } }); markBOChange(); }}
                        style={{ ...inp, fontSize:15, padding:'4px 6px', flex:1 }}/>
                    </div>
                    {sched && (
                      <button onClick={()=>{ updateMenu(m.id, { schedule: null }); markBOChange(); showToast('Schedule cleared, always active','info'); }}
                        style={{ width:'100%', padding:'4px', fontSize:15, fontWeight:600, borderRadius:5, border:'1px dashed var(--bdr)', background:'transparent', color:'var(--t3)', cursor:'pointer', marginBottom:8 }}>
                        Clear schedule (always active)
                      </button>
                    )}
                    <div style={{ display:'flex', gap:6, alignItems:'center', marginBottom:6 }}>
                      <span style={{ fontSize:15, fontWeight:700, color:'var(--t3)', flex:1 }}>Priority</span>
                      <input type="number" min={0} max={99} value={m.priority ?? 0}
                        onChange={e=>{ updateMenu(m.id, { priority: parseInt(e.target.value)||0 }); markBOChange(); }}
                        style={{ ...inp, fontSize:15, padding:'3px 6px', width:50, textAlign:'right' }}/>
                    </div>
                    <div style={{ fontSize:15, color:'var(--t4)', lineHeight:1.4 }}>
                      Higher priority wins when multiple scheduled menus overlap.
                    </div>
                    {!(m.isDefault ?? m.is_default) && (
                      <button onClick={()=>{
                          (menus||[]).forEach(other => {
                            if (other.id !== m.id && (other.isDefault ?? other.is_default)) updateMenu(other.id, { isDefault: false, is_default: false });
                          });
                          updateMenu(m.id, { isDefault: true, is_default: true });
                          markBOChange(); showToast(`"${m.name}" is now the default`,'success');
                        }}
                        style={{ width:'100%', padding:'4px 8px', marginTop:6, fontSize:15, fontWeight:600, borderRadius:5, border:'1px solid var(--acc)', background:'var(--acc-d)', color:'var(--acc)', cursor:'pointer' }}>
                        Set as default
                      </button>
                    )}
                    {/* v5.11.109: one price for every item on this menu (MenuOnePrice.jsx). */}
                    <MenuOnePrice menu={m} categoryLinks={categoryLinks} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* ── PANEL 1: Category tree ─────────────────────────────────────── */}
      {/* v5.5.813: widened toward the handoff's 336px so full category names
          render instead of truncating ("Burgers/Sandwiches", "Hot drinks"). */}
      <div style={{ width:330, borderRight:'1px solid var(--bdr)', display:'flex', flexDirection:'column', overflow:'hidden', background:'var(--bg1)', flexShrink:0 }}>
        <div style={{ padding:'8px 10px', borderBottom:'1px solid var(--bdr)', flexShrink:0 }}>
          <div style={{ display:'flex', gap:6, alignItems:'center' }}>
            <span style={{ fontSize:15, fontWeight:700, color:'var(--t1)', flex:1 }}>Categories</span>
            <button onClick={()=>setAddingCat(v=>!v)} style={{ width:40, height:40, borderRadius:10, cursor:'pointer', background:'var(--acc)', border:'none', color:'#0b0c10', fontSize:15, fontWeight:700, display:'flex', alignItems:'center', justifyContent:'center' }}>+</button>
          </div>
          {/* v5.5.815: find-as-you-type filter over the category tree */}
          <div style={{ position:'relative', marginTop:7 }}>
            <span style={{ position:'absolute', left:8, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', pointerEvents:'none', display:'flex' }}><Icon name="search" size={12} /></span>
            <input value={catFilter} onChange={e=>setCatFilter(e.target.value)}
              onKeyDown={e=>{ if(e.key==='Escape'){ e.stopPropagation(); setCatFilter(''); } }}
              placeholder="Filter categories…" aria-label="Filter categories"
              style={{ ...inp, fontSize:15, padding:'5px 24px 5px 24px' }}/>
            {catFilter && (
              <button onClick={()=>setCatFilter('')} aria-label="Clear category filter" title="Clear"
                style={{ position:'absolute', right:5, top:'50%', transform:'translateY(-50%)', minWidth:24, minHeight:24, borderRadius:4, border:'none', background:'var(--bg3)', color:'var(--t3)', cursor:'pointer', fontSize:15, lineHeight:1, display:'flex', alignItems:'center', justifyContent:'center' }}>×</button>
            )}
          </div>
        </div>

        {addingCat && (
          <div style={{ padding:'8px', borderBottom:'1px solid var(--bdr)', background:'var(--bg2)', flexShrink:0 }}>
            <input style={{ ...inp, fontSize:15, marginBottom:6 }} value={catForm.label} onChange={e=>setCatForm(f=>({...f,label:e.target.value}))} onKeyDown={e=>e.key==='Enter'&&saveNewCat()} placeholder="Category name…" autoFocus/>
            <div style={{ display:'flex', gap:3, flexWrap:'wrap', marginBottom:6 }}>
              {ICONS.slice(0,12).map(ic=><button key={ic} onClick={()=>setCatForm(f=>({...f,icon:ic}))} style={{ minWidth:32,minHeight:32,borderRadius:5,border:`1.5px solid ${catForm.icon===ic?'var(--acc)':'var(--bdr)'}`,background:catForm.icon===ic?'var(--acc-d)':'var(--bg3)',cursor:'pointer',fontSize:15,display:'flex',alignItems:'center',justifyContent:'center',color:'var(--t2)' }}><EmojiIcon value={ic} fallback="utensils" size={13} /></button>)}
            </div>
            <div style={{ display:'flex', gap:3, flexWrap:'wrap', marginBottom:6 }}>
              {COLOURS.map(c=><button key={c} onClick={()=>setCatForm(f=>({...f,color:c}))} style={{ width:16,height:16,borderRadius:'50%',background:c,border:'none',cursor:'pointer',outline:catForm.color===c?'2px solid white':'none',outlineOffset:1 }}/>)}
            </div>
            <select value={catForm.parentId} onChange={e=>setCatForm(f=>({...f,parentId:e.target.value}))} style={{ ...inp, fontSize:15, padding:'4px 7px', marginBottom:6 }}>
              <option value="">Root category</option>
              {roots.map(r=><option key={r.id} value={r.id}>Under: {r.label}</option>)}
            </select>
            <div style={{ display:'flex', gap:5 }}>
              <button onClick={()=>setAddingCat(false)} style={{ flex:1,padding:'4px',borderRadius:6,cursor:'pointer',fontFamily:'inherit',background:'var(--bg3)',border:'1px solid var(--bdr)',color:'var(--t3)',fontSize:15 }}>Cancel</button>
              <button onClick={saveNewCat} disabled={!catForm.label.trim()} style={{ flex:2,padding:'4px',borderRadius:6,cursor:'pointer',fontFamily:'inherit',background:'var(--acc)',border:'none',color:'#0b0c10',fontSize:15,fontWeight:700,opacity:catForm.label.trim()?1:.4 }}>Add</button>
            </div>
          </div>
        )}

        {/* v5.8.73: categories on no menu are not shown under any menu (the tills do not show them
            either). Say so, so they are never lost. */}
        {!addingCat && selMenuId && (() => {
          const onNoMenu = categoriesOnNoMenu(menuCategories, categoryLinks);
          if (!onNoMenu.length) return null;
          return (
            <div style={{ padding:'8px 10px', borderBottom:'1px solid var(--bdr)', background:'var(--acc-d)', fontSize:15, lineHeight:1.45, color:'var(--t2)', flexShrink:0 }}>
              <div style={{ fontWeight:700, color:'var(--acc)', marginBottom:2 }}>{onNoMenu.length === 1 ? '1 category is not on any menu' : `${onNoMenu.length} categories are not on any menu`}</div>
              <div>{onNoMenu.map(c => c.label).join(', ')}. Use Link existing category to put {onNoMenu.length === 1 ? 'it' : 'them'} on this menu.</div>
            </div>
          );
        })()}

        {/* v4.7.5: Link existing category */}
        {!addingCat && selMenuId && (
          <div style={{ padding: '6px 10px', borderBottom: '1px solid var(--bdr)', flexShrink: 0 }}>
            <button onClick={() => setShowLinkPicker(s => !s)}
              style={{ width:'100%', padding:'5px 8px', borderRadius:6, border:'1px dashed var(--bdr2,var(--bdr))', background:'transparent', color:'var(--t3)', cursor:'pointer', fontSize:15, fontFamily:'inherit' }}>
              {showLinkPicker ? '✕ Cancel' : '+ Link existing category'}
            </button>
            {showLinkPicker && (
              <div style={{ marginTop:6, maxHeight:200, overflowY:'auto', background:'var(--bg2)', border:'1px solid var(--bdr)', borderRadius:6, padding:4 }}>
                {(() => {
                  const inMenuCatIds = new Set([
                    ...menuCategories.filter(c => c.menuId === selMenuId).map(c => c.id),
                    ...(categoryLinks||[]).filter(l => l.menu_id === selMenuId).map(l => l.category_id),
                  ]);
                  const available = menuCategories
                    .filter(c => !c.parentId && !c.isSpecial && !inMenuCatIds.has(c.id))
                    .sort((a,b) => (a.label||'').localeCompare(b.label||''));
                  if (available.length === 0) {
                    return <div style={{ padding:8, fontSize:15, color:'var(--t3)', textAlign:'center' }}>No categories left to link.</div>;
                  }
                  return available.map(c => (
                    <button key={c.id} onClick={() => handleLinkCat(c.id)}
                      style={{ display:'flex', width:'100%', alignItems:'center', gap:8, padding:'5px 8px', border:'none', background:'transparent', cursor:'pointer', fontFamily:'inherit', fontSize:15, color:'var(--t1)', textAlign:'left', borderRadius:4 }}
                      onMouseEnter={e=>e.currentTarget.style.background='var(--bg3)'}
                      onMouseLeave={e=>e.currentTarget.style.background='transparent'}>
                      <span style={{ width:6, height:6, borderRadius:2, background:c.color || 'var(--t3)', flexShrink:0 }} />
                      <span style={{ flex:1, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{c.label}</span>
                      {c.scope && c.scope !== 'local' && (
                        <span style={{ fontSize:15, fontFamily:'ui-monospace,monospace', fontWeight:700, color:c.scope==='shared'?'#80b4ff':'#c89bff' }}>{c.scope}</span>
                      )}
                    </button>
                  ));
                })()}
              </div>
            )}
          </div>
        )}

        {/* Root drop zone */}


        {/* v5.5.956: catch-all drop zone. Dropping BELOW the last row (or in any gap)
            used to hit an element with no drop handler, the browser cancelled the
            drag and the row "snapped back" (Liqueurs-to-bottom). Anywhere that isn't
            a category row now means "send to the END of its own level". Row drops
            stopPropagation, so this never double-fires.
            5.12.165 (Peter, 30 Nov 2026: "you can drag one position up and then that's it"): Safari
            hands the drop to this list, not the row under the pointer, once the drag has crossed
            other rows, so every longer drag went to the end. The row the pointer was last over
            (overCatId, kept by every row's dragover) is the drop target; only a drag over no row
            at all still means the end. */}
        <div style={{ flex:1, overflowY:'auto', padding:'4px 6px' }}
          onDragOver={e=>{ if (dragCatId) e.preventDefault(); }}
          onDrop={e=>{ if (dragCatId) onCatDrop(e, overCatId && overCatId!==dragCatId ? overCatId : 'end'); }}>
          {/* v5.5.813 (handoff markers 1 + 2): row actions are hidden at rest and
              fade in on hover. They stay in the DOM and in tab order, revealed on
              :focus-within for keyboard users, and always shown on touch devices
              where there is no hover at all. The count cross-fades inside a
              fixed-width zone so nothing shifts. Delete is neutral until its own
              hover, keeping red reserved for real meaning. */}
          <style>{`
            /* 5.12.242: the buttons show on the picked category, on their own line under
               the name. Nothing ever sits on top of the name. */
            .mm-catrow .mm-grip { opacity:0; transition:opacity .12s; }
            .mm-catrow:hover .mm-grip { opacity:.75; }
            .mm-del:hover { background:var(--red-d) !important; border-color:var(--red-b) !important; color:var(--red) !important; }
            @media (hover:none) {
              .mm-catrow .mm-grip { opacity:.75; }
            }
          `}</style>
          {(() => {
            // v5.5.815: find-as-you-type. A root shows if it matches OR any of its
            // children match (so the hierarchy still reads); when a root matches,
            // all its children stay visible.
            const q = catFilter.trim().toLowerCase();
            const hit = c => (c.label || '').toLowerCase().includes(q);
            const kidsOf = id => menuCategories.filter(c => c.parentId === id).sort((a,b)=>((a.sortOrder||0)-(b.sortOrder||0)) || String(a.label||'').localeCompare(String(b.label||'')));  // v5.5.950 tiebreak
            const visibleRoots = q
              ? roots.filter(r => hit(r) || kidsOf(r.id).some(hit))
              : roots;
            if (q && visibleRoots.length === 0) {
              return <div style={{ textAlign:'center', padding:'20px 8px', color:'var(--t4)', fontSize:15 }}>No categories match “{catFilter.trim()}”</div>;
            }
            return visibleRoots.map(cat=>{
            const allKids  = kidsOf(cat.id);
            const children = q && !hit(cat) ? allKids.filter(hit) : allKids;
            // Collapsed is ignored while searching, and a collapsed parent always
            // opens if the selected category is one of its children — selection is
            // never hidden behind a closed group.
            const isCollapsed = !q && collapsed.has(cat.id) && !allKids.some(s=>s.id===selCatId);
            const count    = menuItems.filter(i=>!i.archived&&i.type!=='subitem'&&(i.cat===cat.id||children.some(s=>s.id===i.cat))).length;
            const active   = selCatId===cat.id;
            const over     = overCatId===cat.id;
            const dragging = dragCatId===cat.id;
            const draggedC = menuCategories.find(c=>c.id===dragCatId);
            const isReorder= over && draggedC?.parentId===cat.parentId;
            const color    = cat.color||'#3b82f6';
            return (
              <div key={cat.id} style={{ opacity:dragging?.3:1 }}>
                <div className="mm-catrow" draggable onDragStart={e=>{setDragCatId(cat.id);beginDrag(e,cat.id);}} onDragOver={e=>dragOver(e,cat.id,overCatId,setOverCatId)} onDragEnd={()=>{setDragCatId(null);setOverCatId(null);}} onDrop={e=>onCatDrop(e,cat.id)} onClick={()=>{setSelCatId(cat.id);setSelItemId(null);setSearch('');}}
                  style={{ display:'flex', flexWrap:'wrap', alignItems:'center', gap:7, minHeight:44, padding:'4px 8px', borderRadius:8, marginTop:6, cursor:'grab', userSelect:'none', border:`1.5px solid ${!isReorder&&over?'var(--acc)':active?color+'55':'transparent'}`, boxShadow: isReorder ? 'inset 0 3px 0 0 var(--acc)' : undefined, background:!isReorder&&over?'var(--acc-d)':active?color+'18':'transparent' }}>
                  <span className="mm-grip" style={{ fontSize:15, color:'var(--t4)', flexShrink:0 }}>⣿</span>
                  {/* v5.5.815: collapse/expand — only on groups that have children */}
                  {allKids.length > 0 ? (
                    <button onClick={e=>{e.stopPropagation();toggleCollapsed(cat.id);}}
                      title={isCollapsed ? 'Expand group' : 'Collapse group'}
                      aria-label={isCollapsed ? 'Expand group' : 'Collapse group'}
                      style={{ minWidth:23, minHeight:23, flexShrink:0, border:'none', background:'transparent', cursor:'pointer', color:'var(--t4)', fontSize:15, lineHeight:1, padding:0, display:'flex', alignItems:'center', justifyContent:'center', transform:isCollapsed?'rotate(-90deg)':'none', transition:'transform .14s' }}>▼</button>
                  ) : <span style={{ width:15, flexShrink:0 }}/>}
                  <div style={{ width:8, height:8, borderRadius:3, background:color, flexShrink:0, boxShadow:'inset 0 0 0 1px rgba(0,0,0,.1)' }}/>
                  <CatGlyph cat={cat} size={20}/>
                  <span title={cat.label} style={{ fontSize:16, fontWeight:active?700:600, color:active?color:(count===0?'var(--t3)':'var(--t1)'), flex:1, whiteSpace:'normal', overflowWrap:'anywhere', lineHeight:1.25, minWidth:0 }}>{cat.label}</span>
                  {msmSiteOnlyCategory(cat.id) && <span data-testid="category-site-only" title="Made at this site. The Multi site menu does not run it, so its changes never reach the other sites." style={{ fontSize:15, fontWeight:700, color:'var(--amb, #b45309)', border:'1px solid currentColor', borderRadius:5, padding:'1px 5px', flexShrink:0, whiteSpace:'nowrap' }}>This site only</span>}
                  {/* 5.12.242: count only; the buttons show under the picked category */}
                  <span className="mm-count" style={{ flexShrink:0, minWidth:24, textAlign:'right', fontSize:15, fontVariantNumeric:'tabular-nums', color:count===0?'var(--t4)':'var(--t3)' }}>{count}</span>
{active && (<div className="mm-acts" onClick={e=>e.stopPropagation()} style={{ flexBasis:'100%', display:'flex', flexWrap:'wrap', gap:6, padding:'6px 0 2px 38px', cursor:'default' }}>
                      <button data-testid="category-up" onClick={e=>{e.stopPropagation();moveCatStep(cat.id,-1,visibleRoots);}} title="Move up" aria-label={`Move ${cat.label} up`} style={{ minWidth:40,minHeight:40,borderRadius:8,border:'1px solid var(--bdr)',background:'var(--bg1)',color:'var(--t2)',cursor:'pointer',fontSize:17,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>▲</button>
                      <button data-testid="category-down" onClick={e=>{e.stopPropagation();moveCatStep(cat.id,1,visibleRoots);}} title="Move down" aria-label={`Move ${cat.label} down`} style={{ minWidth:40,minHeight:40,borderRadius:8,border:'1px solid var(--bdr)',background:'var(--bg1)',color:'var(--t2)',cursor:'pointer',fontSize:17,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>▼</button>
                      <button onClick={e=>{e.stopPropagation();setEditingCat(cat);}} title={CATEGORY_PHOTO_COPY.editCategory} aria-label={CATEGORY_PHOTO_COPY.editCategory} style={{ minWidth:40,minHeight:40,borderRadius:8,border:'1px solid var(--bdr)',background:'var(--bg1)',color:'var(--t2)',cursor:'pointer',fontSize:17,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>✎</button>
                      <button onClick={e=>{e.stopPropagation();setMovingCatId(cat.id);}} title="Move / nest this category" style={{ minWidth:40,minHeight:40,borderRadius:8,border:'1px solid var(--bdr)',background:'var(--bg1)',color:'var(--t2)',cursor:'pointer',fontSize:17,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>↕</button>
                      {msmCategoryDeleteWords(cat.id) ? <span data-testid="category-managed-lock" title={msmCategoryDeleteWords(cat.id)} style={{ minHeight:40,padding:'0 12px',borderRadius:8,border:'1px solid var(--bdr)',background:'var(--bg1)',color:'var(--t3)',fontSize:15,fontWeight:700,display:'flex',alignItems:'center',cursor:'help' }}>Managed</span> : <button className="mm-del" onClick={e=>{e.stopPropagation();const why=siteCategoryDeleteWords(cat.id,menuCategories,menuItems);if(why){showToast(why,'error');return;}if(confirm(`Delete "${cat.label}"? It is empty, so nothing else changes.`)){removeCategory(cat.id);if(selCatId===cat.id)setSelCatId(null);markBOChange();}}} title="Delete category" style={{ minWidth:40,minHeight:40,borderRadius:8,border:'1px solid var(--bdr)',background:'var(--bg1)',color:'var(--t2)',cursor:'pointer',fontSize:17,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>×</button>}
                    </div>)}
                </div>
                {/* Subcats — hidden while the group is collapsed */}
                {!isCollapsed && children.map(sub=>{
                  const sa = selCatId===sub.id;
                  const so = overCatId===sub.id;
                  const dc = menuCategories.find(c=>c.id===dragCatId);
                  const sr = so && dc?.parentId===sub.parentId;
                  const sc = sub.color||'#3b82f6';
                  return (
                    <div key={sub.id} style={{ opacity:dragCatId===sub.id?.3:1 }}>
                      {sr && <div style={{ height:2, background:'var(--acc)', borderRadius:2, margin:'1px 12px' }}/>}
                      {(() => { const subCount = menuItems.filter(i=>!i.archived&&i.type!=='subitem'&&i.cat===sub.id).length; return (
                      <div className="mm-catrow" draggable onDragStart={e=>{setDragCatId(sub.id);beginDrag(e,sub.id);}} onDragOver={e=>dragOver(e,sub.id,overCatId,setOverCatId)} onDragEnd={()=>{setDragCatId(null);setOverCatId(null);}} onDrop={e=>onCatDrop(e,sub.id)} onClick={()=>{setSelCatId(sub.id);setSelItemId(null);setSearch('');}}
                        style={{ display:'flex', flexWrap:'wrap', alignItems:'center', gap:6, minHeight:40, padding:'4px 8px 4px 12px', margin:'1px 0 0 26px', borderRadius:'0 7px 7px 0', cursor:'grab',
                          borderLeft:'2px solid var(--bdr)',
                          border:`1.5px solid ${!sr&&so?'var(--acc)':sa?sc+'55':'transparent'}`, borderLeftWidth:2, borderLeftColor:!sr&&so?'var(--acc)':sa?sc+'55':'var(--bdr)',
                          background:!sr&&so?'var(--acc-d)':sa?sc+'18':'transparent' }}>
                        <CatGlyph cat={sub} size={17}/>
                        <span title={sub.label} style={{ fontSize:16, fontWeight:sa?700:500, color:sa?sc:(subCount===0?'var(--t3)':'var(--t2)'), flex:1, whiteSpace:'normal', overflowWrap:'anywhere', lineHeight:1.25, minWidth:0 }}>{sub.label}</span>
                        {msmSiteOnlyCategory(sub.id) && <span data-testid="category-site-only" title="Made at this site. The Multi site menu does not run it, so its changes never reach the other sites." style={{ fontSize:15, fontWeight:700, color:'var(--amb, #b45309)', border:'1px solid currentColor', borderRadius:5, padding:'1px 5px', flexShrink:0, whiteSpace:'nowrap' }}>This site only</span>}
                        <span className="mm-count" style={{ flexShrink:0, minWidth:24, textAlign:'right', fontSize:15, fontVariantNumeric:'tabular-nums', color:subCount===0?'var(--t4)':'var(--t3)' }}>{subCount}</span>
{sa && (<div className="mm-acts" onClick={e=>e.stopPropagation()} style={{ flexBasis:'100%', display:'flex', flexWrap:'wrap', gap:6, padding:'6px 0 2px 24px', cursor:'default' }}>
                            <button onClick={e=>{e.stopPropagation();setEditingCat(sub);}} title={CATEGORY_PHOTO_COPY.editCategory} aria-label={CATEGORY_PHOTO_COPY.editCategory} style={{ minWidth:40,minHeight:40,borderRadius:8,border:'1px solid var(--bdr)',background:'var(--bg1)',color:'var(--t2)',cursor:'pointer',fontSize:17,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>✎</button>
                            <button onClick={e=>{e.stopPropagation();setMovingCatId(sub.id);}} title="Move / un-nest" style={{ minWidth:40,minHeight:40,borderRadius:8,border:'1px solid var(--bdr)',background:'var(--bg1)',color:'var(--t2)',cursor:'pointer',fontSize:17,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>↕</button>
                            {msmCategoryDeleteWords(sub.id) ? <span data-testid="category-managed-lock" title={msmCategoryDeleteWords(sub.id)} style={{ minHeight:40,padding:'0 12px',borderRadius:8,border:'1px solid var(--bdr)',background:'var(--bg1)',color:'var(--t3)',fontSize:15,fontWeight:700,display:'flex',alignItems:'center',cursor:'help' }}>Managed</span> : <button className="mm-del" onClick={e=>{e.stopPropagation();const why=siteCategoryDeleteWords(sub.id,menuCategories,menuItems);if(why){showToast(why,'error');return;}if(confirm(`Delete "${sub.label}"?`)){removeCategory(sub.id);if(selCatId===sub.id)setSelCatId(null);markBOChange();}}} title="Delete" style={{ minWidth:40,minHeight:40,borderRadius:8,border:'1px solid var(--bdr)',background:'var(--bg1)',color:'var(--t2)',cursor:'pointer',fontSize:17,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>×</button>}
                          </div>)}
                      </div> ); })()}
                    </div>
                  );
                })}
              </div>
            );
            });
          })()}
          {roots.length===0 && <div style={{ textAlign:'center', padding:'20px 6px', color:'var(--t4)', fontSize:15 }}>No categories.<br/>Click + to add one.</div>}
        </div>
      </div>

      {/* ── PANEL 2: Item GRID (mirrors POS) ───────────────────────────── */}
      <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden', minWidth:0 }}>
        {selCat || search.trim() ? (<>
          {/* Toolbar */}
          <div style={{ padding:'8px 12px', borderBottom:'1px solid var(--bdr)', background:'var(--bg1)', display:'flex', gap:8, alignItems:'center', flexShrink:0 }}>
            {selCat && (
              <div style={{ display:'flex', alignItems:'center', gap:6 }}>
                <div style={{ width:28, height:28, borderRadius:8, background:`${selCat.color||'#3b82f6'}22`, display:'flex', alignItems:'center', justifyContent:'center', fontSize:16 }}>{selCat.icon && <EmojiIcon value={selCat.icon} fallback="utensils" size={16} />}</div>
                <span style={{ fontSize:19, fontWeight:800, color:'var(--t1)' }}>{selCat.label}</span>
                <span style={{ fontSize:15, color:'var(--t4)' }}>{displayItems.length} items</span>
                {/* v5.8.65: a visible way to the category photo (it lives in the edit modal) */}
                {(() => { const ph = categoryPhotoUrl(selCat); return (
                  <button onClick={()=>setEditingCat(selCat)} title={CATEGORY_PHOTO_COPY.editCategory}
                    style={{ display:'flex', alignItems:'center', gap:6, marginLeft:4, padding:'3px 10px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr2)', color:'var(--t2)', fontSize:15, fontWeight:600, flexShrink:0 }}>
                    {ph && <img src={ph} alt="" style={{ width:36, height:21, objectFit:'cover', borderRadius:4, display:'block' }}/>}
                    {ph ? CATEGORY_PHOTO_COPY.editPhoto : CATEGORY_PHOTO_COPY.addPhoto}
                  </button>
                ); })()}
              </div>
            )}
            {selCat && !search && (
              <button onClick={addSpacer} title="Add blank spacer cell to this category's grid"
                style={{ padding:'5px 10px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr2)', color:'var(--t3)', fontSize:15, fontWeight:600, flexShrink:0, marginLeft:'auto' }}>
                + Spacer
              </button>
            )}
            <div style={{ position:'relative', flex:1, maxWidth:260 }}>
              <span style={{ position:'absolute', left:9, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', display:'flex' }}><Icon name="search" size={14} /></span>
              <input style={{ ...inp, paddingLeft:28, fontSize:15 }} placeholder="Search all items…" value={search} onChange={e=>setSearch(e.target.value)}/>
              {search && <button onClick={()=>setSearch('')} style={{ position:'absolute', right:8, top:'50%', transform:'translateY(-50%)', background:'none', border:'none', color:'var(--t4)', cursor:'pointer', fontSize:17 }}>×</button>}
            </div>
            <div style={{ marginLeft:'auto', display:'flex', gap:6 }}>
              <div style={{ display:'flex', borderRadius:8, overflow:'hidden', border:'1px solid var(--bdr)' }}>
                {[['grid','⊞ Grid'],['list','☰ List']].map(([m,l]) => (
                  <button key={m} onClick={()=>setViewMode(m)} style={{ padding:'5px 10px', cursor:'pointer', fontFamily:'inherit', background:viewMode===m?'var(--acc-d)':'var(--bg3)', border:'none', borderRight:'1px solid var(--bdr)', color:viewMode===m?'var(--acc)':'var(--t3)', fontSize:15, fontWeight:viewMode===m?700:400 }}>{l}</button>
                ))}
              </div>
              <button onClick={()=>setShowAddPanel(v=>!v)} style={{ padding:'6px 12px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--acc)', border:'none', color:'#0b0c10', fontSize:15, fontWeight:700 }}>+ Add items</button>
            </div>
          </div>


          {/* ── Add items from library panel ─────────────────────── */}
          {showAddPanel && selCat && (() => {
            const catItemIds = new Set(displayItems.map(i=>i.id));
            const q = addSearch.toLowerCase().trim();
            const notInCat = menuItems.filter(i =>
              !i.archived && !i.parentId && !isOptionOnlyItem(i) &&
              i.cat !== selCat.id && !(i.cats||[]).includes(selCat.id) &&
              (q==='' || (i.menuName||i.name||'').toLowerCase().includes(q) || (i.description||'').toLowerCase().includes(q))
            ).sort((a,b)=>(a.menuName||a.name||'').localeCompare(b.menuName||b.name||''));
            // 5.12.162 (Peter, 30 Nov 2026: "I add a product it says its added but then its not
            // there"): a product the Multi site menu runs has its categories set by head office, so
            // the save here was refused and the screen still said "added". Now it says where to do it.
            const headOffice = (item) => {
              if (!isMsmManaged(item.id)) return false;
              showToast(`${item.menuName||item.name} is run by the Multi site menu, so its categories are set there. Open the Multi site menu, add ${selCat.label} there if it is not, put the product in it, then publish.`, 'warning');
              return true;
            };
            const addToCat = (item) => {
              if (headOffice(item)) return;
              if (!item.cat) { updateMenuItem(item.id,{cat:selCat.id}); }
              else { updateMenuItem(item.id,{cats:[...(item.cats||[]).filter(c=>c!==selCat.id),selCat.id]}); }
              markBOChange(); showToast(`${item.menuName||item.name} added to ${selCat.label}`,'success');
            };
            const removeFromCat = (item) => {
              if (headOffice(item)) return;
              if (item.cat===selCat.id) { updateMenuItem(item.id,{cat:item.cats?.[0]||'',cats:(item.cats||[]).slice(1)}); }
              else { updateMenuItem(item.id,{cats:(item.cats||[]).filter(c=>c!==selCat.id)}); }
              markBOChange(); showToast(`Removed from ${selCat.label}`,'info');
            };
            return (
              <div style={{ borderBottom:'2px solid var(--acc-b)', background:'var(--acc-d)', flexShrink:0, maxHeight:260, display:'flex', flexDirection:'column', overflow:'hidden' }}>
                <div style={{ padding:'8px 12px', display:'flex', gap:8, alignItems:'center', flexShrink:0, borderBottom:'1px solid var(--acc-b)' }}>
                  <span style={{ fontSize:15, fontWeight:700, color:'var(--acc)' }}>Add items to {selCat.label}</span>
                  <div style={{ position:'relative', flex:1, maxWidth:320 }}>
                    <span style={{ position:'absolute',left:9,top:'50%',transform:'translateY(-50%)',fontSize:15,color:'var(--t4)', display:'flex' }}><Icon name="search" size={14} /></span>
                    <input autoFocus style={{ ...inp, paddingLeft:28, fontSize:15 }} value={addSearch} onChange={e=>setAddSearch(e.target.value)} placeholder="Search items to add…"/>
                    {addSearch&&<button onClick={()=>setAddSearch('')} style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',background:'none',border:'none',color:'var(--t4)',cursor:'pointer',fontSize:17 }}>×</button>}
                  </div>
                  <button onClick={()=>{setShowAddPanel(false);setAddSearch('');}} style={{ padding:'4px 10px',borderRadius:7,cursor:'pointer',fontFamily:'inherit',background:'var(--bg3)',border:'1px solid var(--bdr)',color:'var(--t3)',fontSize:15 }}>Done</button>
                </div>
                <div style={{ overflowY:'auto', flex:1 }}>
                  {/* Items already in this category */}
                  {displayItems.length>0&&(
                    <div style={{ padding:'4px 12px 2px', fontSize:15, fontWeight:700, color:'var(--acc)', marginTop:4 }}>
                      Already in {selCat.label} ({displayItems.length})
                    </div>
                  )}
                  {displayItems.map(item=>(
                    <div key={item.id} style={{ display:'flex',alignItems:'center',gap:10,padding:'6px 12px',borderBottom:'1px solid var(--acc-b)' }}>
                      <div style={{ flex:1,minWidth:0 }}>
                        <span style={{ fontSize:15,fontWeight:600,color:'var(--t1)' }}>{item.menuName||item.name}</span>
                        <span style={{ fontSize:15,color:'var(--t4)',marginLeft:8 }}>{money((item.pricing?.base??item.price??0))}</span>
                      </div>
                      <span style={{ fontSize:15,fontWeight:600,padding:'2px 7px',borderRadius:6,background:'var(--grn-d)',color:'var(--grn)',border:'1px solid var(--grn-b)' }}>✓ In menu</span>
                      <button onClick={()=>removeFromCat(item)} style={{ padding:'3px 8px',borderRadius:6,cursor:'pointer',fontFamily:'inherit',background:'var(--red-d)',border:'1px solid var(--red-b)',color:'var(--red)',fontSize:15,fontWeight:600 }}>Remove</button>
                    </div>
                  ))}
                  {/* Items NOT in this category */}
                  {notInCat.length>0&&(
                    <div style={{ padding:'4px 12px 2px', fontSize:15, fontWeight:700, color:'var(--t4)', marginTop:6 }}>
                      Available to add {addSearch?`matching "${addSearch}"`:''}
                    </div>
                  )}
                  {notInCat.slice(0,20).map(item=>{
                    const itemCat = menuCategories.find(c=>c.id===item.cat);
                    return (
                      <div key={item.id} style={{ display:'flex',alignItems:'center',gap:10,padding:'6px 12px',borderBottom:'1px solid var(--bdr)',background:'var(--bg2)' }}>
                        <div style={{ flex:1,minWidth:0 }}>
                          <span style={{ fontSize:15,fontWeight:600,color:'var(--t1)' }}>{item.menuName||item.name}</span>
                          {itemCat&&<span style={{ fontSize:15,color:'var(--t4)',marginLeft:7,display:'inline-flex',alignItems:'center',gap:3 }}>{itemCat.icon && <EmojiIcon value={itemCat.icon} fallback="utensils" size={10} />}{itemCat.label}</span>}
                          <span style={{ fontSize:15,color:'var(--t4)',marginLeft:8 }}>{money((item.pricing?.base??item.price??0))}</span>
                        </div>
                        {isMsmManaged(item.id)
                          ? <span title="Run by the Multi site menu: its categories are set there" style={{ fontSize:15,fontWeight:700,color:'var(--t3)',flexShrink:0 }}>Set by head office</span>
                          : <button onClick={()=>addToCat(item)} style={{ padding:'4px 10px',borderRadius:7,cursor:'pointer',fontFamily:'inherit',background:'var(--acc)',border:'none',color:'#0b0c10',fontSize:15,fontWeight:700,flexShrink:0 }}>+ Add</button>}
                      </div>
                    );
                  })}
                  {notInCat.length===0&&addSearch&&(
                    <div style={{ padding:'12px',textAlign:'center',fontSize:15,color:'var(--t4)' }}>No items matching "{addSearch}", create it in the Items tab</div>
                  )}
                  {notInCat.length===0&&!addSearch&&displayItems.length>0&&(
                    <div style={{ padding:'12px',textAlign:'center',fontSize:15,color:'var(--t4)' }}>All items are already in this category</div>
                  )}
                </div>
              </div>
            );
          })()}

          {viewMode==='list' ? (
            <ListItemView
              items={displayItems} menuItems={menuItems} selItemId={selItemId} setSelItemId={setSelItemId}
              catColor={selCat?.color||'var(--acc)'} addMenuItem={addMenuItem}
              updateMenuItem={updateMenuItem} markBOChange={markBOChange} showToast={showToast}
              eightySixIds={eightySixIds} modifierGroupDefs={modifierGroupDefs}/>
          ) : (<>
          <div style={{ flex:1, overflowY:'auto', overflowX:'auto', padding:'12px' }}
            onDragOver={e=>e.preventDefault()}
            onDrop={e=>{ if(dragItemId&&!overItemId){ const max=Math.max(...displayItems.map(i=>i.sortOrder??0),0); updateMenuItem(dragItemId,{sortOrder:max+1}); markBOChange(); setDragItemId(null); } }}>
            {displayItems.length===0 ? (
              <div style={{ textAlign:'center', padding:'48px 0', color:'var(--t4)' }}>
                <div style={{ opacity:.15, marginBottom:10, display:'flex', justifyContent:'center' }}><EmojiIcon value={selCat?.icon} fallback="utensils" size={36} /></div>
                <div style={{ fontSize:17, fontWeight:600, color:'var(--t3)', marginBottom:8 }}>No items in {selCat?.label||'this category'}</div>
                <button onClick={()=>setShowAddPanel(true)} style={{ padding:'8px 18px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', background:'var(--acc)', border:'none', color:'#0b0c10', fontSize:17, fontWeight:700 }}>+ Add items to this category</button>
              </div>
            ) : (
              // v5.5.817: LOCKED TO THE POS GRID. This is a layout editor, not a
              // gallery — position N here is position N on the till, which is the
              // whole point of the Spacer cells. So the column count, row height and
              // gap are copied from POSSurface's item grid (repeat(6,1fr),
              // gridAutoRows minmax(110px,auto), gap 8). It must NEVER reflow to a
              // different column count: that would silently misrepresent the layout
              // the operator is building. When the pane is too narrow the columns
              // hold their minimum and the area scrolls sideways instead.
              <div style={{
                display:'grid',
                gridTemplateColumns:'repeat(6, minmax(118px, 1fr))',
                gridAutoRows:'minmax(110px, auto)',
                gap:8,
                alignContent:'start',
                maxWidth:1180,          // keeps till-like proportions on a big monitor
                minWidth:6*118 + 5*8,   // 6 columns never collapse below a usable size
              }}>
                {gridWithSpacers.map(item=>{
                  // Spacer cell — draggable blank layout cell
                  if (item._spacer) return (
                    <div key={item.id}
                      draggable
                      onDragStart={e=>{setDragItemId(item.id);beginDrag(e,item.id);}}
                      onDragOver={e=>{e.preventDefault();if(dragItemId&&dragItemId!==item.id)setOverItemId(item.id);}}
                      onDragLeave={()=>setOverItemId(null)}
                      onDragEnd={()=>{setDragItemId(null);setOverItemId(null);}}
                      onDrop={e=>{e.preventDefault();e.stopPropagation();reorderGrid(dragItemId,item.id);setDragItemId(null);setOverItemId(null);}}
                      style={{ position:'relative', borderRadius:14, minHeight:90, opacity:dragItemId===item.id?.3:1,
                        border:`2px dashed ${overItemId===item.id?'var(--acc)':'var(--bdr2)'}`,
                        background:overItemId===item.id?'var(--acc-d)':'var(--bg3)',
                        display:'flex', alignItems:'center', justifyContent:'center', flexDirection:'column', gap:4,
                        cursor:'grab', transition:'all .1s' }}>
                      <span style={{ fontSize:20, opacity:.2 }}>□</span>
                      <span style={{ fontSize:15, color:'var(--t4)', fontWeight:600 }}>SPACER</span>
                      <button onClick={e=>{e.stopPropagation();removeSpacer(item.id);}}
                        style={{ position:'absolute', top:4, right:4, minWidth:26, minHeight:26, borderRadius:5, border:'1px solid var(--bdr)', background:'var(--bg4)', color:'var(--t4)', cursor:'pointer', fontSize:15, display:'flex', alignItems:'center', justifyContent:'center', fontFamily:'inherit' }}>×</button>
                    </div>
                  );

                  const active   = selItemId===item.id;
                  const isOver   = overItemId===item.id;
                  const isDragging= dragItemId===item.id;
                  const isParent = menuItems.some(c=>c.parentId===item.id&&!c.archived);
                  const is86     = eightySixIds.includes(item.id);
                  const p        = item.pricing||{base:item.price||0};
                  const children = menuItems.filter(c=>c.parentId===item.id&&!c.archived);
                  const catColor = (menuCategories.find(c=>c.id===item.cat)||selCat)?.color||'#3b82f6';
                  return (
                    <div key={item.id} style={{ opacity:isDragging?.3:1 }}>
                      <div
                        draggable
                        onDragStart={e=>{setDragItemId(item.id);beginDrag(e,item.id);}}
                        onDragOver={e=>{ e.preventDefault(); if(dragItemId&&dragItemId!==item.id&&overItemId!==item.id) setOverItemId(item.id); }}
                        onDragLeave={()=>setOverItemId(null)}
                        onDragEnd={()=>{setDragItemId(null);setOverItemId(null);}}
                        onDrop={e=>{e.preventDefault();e.stopPropagation();/* v5.12.86: the grid's catch all below used to fire too and send the tile to the end */reorderGrid(dragItemId,item.id);}}
                        onClick={()=>setSelItemId(active?null:item.id)}
                        // v5.9.32: the drop marker is drawn ON the tile, not inserted above
                        // it. As a real element it pushed every tile below down 6px the
                        // moment you hovered, which moved the target out from under the
                        // pointer mid drag.
                        style={{ boxShadow: isOver ? 'inset 0 3px 0 0 var(--acc)' : undefined,
                          // v5.5.813 (handoff marker 6): equal-height cards, ink price,
                          // 2-line clamped description, selection reads as a ring.
                          position:'relative', borderRadius:14, cursor:'pointer', userSelect:'none',
                          border:`2px solid ${active?'var(--acc)':'var(--bdr)'}`,
                          background:active?'var(--acc-d)':'var(--bg2)',
                          // height:100% so the card fills the POS-sized row box above
                          overflow:'hidden', height:'100%', minHeight:110, display:'flex', flexDirection:'column',
                          boxShadow:active?'0 0 0 3px var(--acc-b)':'none',
                          transition:'border-color .1s, box-shadow .1s',
                        }}>
                        {/* Colour bar — matches POS */}
                        <div style={{ position:'absolute', left:0, top:0, bottom:0, width:4, background:catColor, opacity:.8 }}/>
                        {/* marker 7: stock state is visible while scanning, not only after opening */}
                        {is86 && <span style={{ position:'absolute', top:9, right:9, zIndex:2, fontSize:15, fontWeight:800, padding:'2px 6px', borderRadius:6, background:'var(--red-d)', color:'var(--red)', border:'1px solid var(--red-b)', lineHeight:1.3 }}>86</span>}
                        <div style={{ padding:'11px 11px 10px 14px', display:'flex', flexDirection:'column', gap:5, flex:1 }}>
                          <div title={item.menuName||item.name} style={{ fontSize:17, fontWeight:700, color:active?'var(--acc)':'var(--t1)', lineHeight:1.25, paddingRight:is86?30:14 }}>
                            {item.menuName||item.name}
                          </div>
                          {item.description && <div style={{ fontSize:15, color:'var(--t4)', lineHeight:1.4, overflow:'hidden', display:'-webkit-box', WebkitLineClamp:2, WebkitBoxOrient:'vertical' }}>{item.description}</div>}
                          <div style={{ marginTop:'auto', display:'flex', alignItems:'center', gap:5, flexWrap:'wrap' }}>
                            {isParent ? (
                              <span style={{ fontSize:17, fontWeight:700, color:'var(--t1)', fontVariantNumeric:'tabular-nums' }}>from {money(Math.min(...children.map(c=>c.pricing?.base??c.price??0)))}</span>
                            ) : (
                              <span style={{ fontSize:17, fontWeight:700, color:'var(--t1)', fontVariantNumeric:'tabular-nums' }}>{p.base>0?`${money(p.base)}`:'free'}</span>
                            )}
                            
                            {/* 5.12.242: sizes toggle sits on the price line, never on top of it */}
                        {isParent && (
                          <button onClick={e=>{e.stopPropagation();setExpandedParentId(expandedParentId===item.id?null:item.id);}}
                            style={{ minHeight:36, fontSize:15, fontWeight:700, padding:'4px 10px', borderRadius:8, whiteSpace:'nowrap', cursor:'pointer', fontFamily:'inherit',
                              background:expandedParentId===item.id?catColor+'33':'var(--bg3)', border:`1px solid ${expandedParentId===item.id?catColor+'55':'var(--bdr)'}`,
                              color:expandedParentId===item.id?catColor:'var(--t2)' }}>
                            {expandedParentId===item.id?'▲ Hide sizes':`▼ ${children.length} sizes`}
                          </button>
                        )}
                            {(item.assignedModifierGroups||[]).length>0 && <span style={{ fontSize:15, color:'var(--t3)', padding:'1px 5px', borderRadius:6, background:'var(--bg3)', border:'1px solid var(--bdr)', fontWeight:700 }}>⊕ options</span>}
                            {(item.allergens||[]).length>0 && <span style={{ fontSize:15, color:'#3B6FD8', fontWeight:700 }}>△{item.allergens.length}</span>}
                          </div>
                        </div>
                        {/* Drag handle — top right */}
                        <div style={{ position:'absolute', top:4, right:6, fontSize:15, color:'var(--t4)', cursor:'grab', lineHeight:1 }}>⣿</div>
                        
                      </div>
                      {/* Inline variant children — shown when expanded */}
                      {isParent && expandedParentId===item.id && (
                        <div style={{ margin:'4px 0 0', padding:'8px', background:'var(--bg3)', borderRadius:10, border:`1px solid ${catColor}33` }}>
                          <div style={{ fontSize:15, fontWeight:700, color:catColor, marginBottom:6 }}>Variants, {children.length} sizes</div>
                          <div style={{ display:'flex', flexWrap:'wrap', gap:6 }}>
                            {children.sort(compareMenuItems).map(child=>{
                              const cp = child.pricing?.base ?? child.price ?? 0;
                              const isSelChild = selItemId===child.id;
                              return (
                                <button key={child.id} onClick={e=>{e.stopPropagation();setSelItemId(isSelChild?null:child.id);}}
                                  style={{ display:'flex', flexDirection:'column', alignItems:'flex-start', padding:'8px 10px', borderRadius:10, cursor:'pointer', fontFamily:'inherit',
                                    border:`1.5px solid ${isSelChild?'var(--acc)':catColor+'44'}`, background:isSelChild?'var(--acc-d)':catColor+'11',
                                    minWidth:90, flex:'1 1 90px', maxWidth:140 }}>
                                  <div style={{ fontSize:15, fontWeight:700, color:isSelChild?'var(--acc)':'var(--t1)', marginBottom:4 }}>{child.menuName||child.name}</div>
                                  <div style={{ fontSize:17, fontWeight:800, color:catColor, fontFamily:'var(--font-mono)' }}>{money(cp)}</div>
                                  {(child.allergens||[]).length>0 && <div style={{ fontSize:15, color:'var(--red)', marginTop:3 }}><Icon name="warn" size={10} style={{ display:'inline-block', verticalAlign:'-1px', marginRight:2 }} />{child.allergens.length}</div>}
                                </button>
                              );
                            })}
                            <button onClick={e=>{e.stopPropagation();
                              addSizeTo(item, {name:'New variant', menuName:'New variant', type:'simple', parentId:item.id, cat:item.cat,
                                allergens:[], pricing:{base:0}, assignedModifierGroups:[], cats:[]}, menuItems, addMenuItem, updateMenuItem);
                              markBOChange(); showToast('Variant added','success');
                            }} style={{ display:'flex', alignItems:'center', justifyContent:'center', padding:'8px', borderRadius:10, cursor:'pointer', fontFamily:'inherit',
                              border:`1.5px dashed ${catColor}55`, background:'transparent', color:catColor, fontSize:20, minWidth:44, opacity:.6 }}>+</button>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          <div style={{ padding:'5px 12px', borderTop:'1px solid var(--bdr)', fontSize:15, color:'var(--t4)', background:'var(--bg1)', display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
            <span style={{ display:'inline-flex', alignItems:'center', gap:5, fontWeight:700, color:'var(--t3)' }}>
              <span style={{ width:5, height:5, borderRadius:'50%', background:'var(--acc)' }}/>
              This is the POS layout: 6 columns, the same as on the POS screen
            </span>
            <span>Drag cards to reorder · use + Spacer to leave a gap · reflects on POS instantly</span>
          </div>
          </>
          )}
        </>) : (
          <div style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', flexDirection:'column', gap:10, color:'var(--t4)' }}>
            <span style={{ opacity:.12, display:'flex' }}><Icon name="utensils" size={40} /></span>
            <span style={{ fontSize:17, fontWeight:600, color:'var(--t3)' }}>Select a category to see its items</span>
            <span style={{ fontSize:15, color:'var(--t4)' }}>or use search to find any item</span>
            <div style={{ position:'relative', marginTop:4 }}>
              <span style={{ position:'absolute', left:9, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', display:'flex' }}><Icon name="search" size={14} /></span>
              <input style={{ ...inp, paddingLeft:28, width:260 }} placeholder="Search all items…" value={search} onChange={e=>setSearch(e.target.value)} autoFocus/>
            </div>
          </div>
        )}
      </div>

      {/* ── PANEL 3: Item editor ────────────────────────────────────────── */}
      {/* onArchive: archiveMenuItem is async and toasts its own failure — the
          "Archived" confirmation must wait for the row to actually flip. */}
      {selItem && (
        <ItemEditor key={selItem.id} item={selItem}
          allCategories={menuCategories.filter(c=>!c.isSpecial)}
          onUpdate={patch=>{updateMenuItem(selItem.id,patch);markBOChange();}}
          onArchive={async ()=>{const id=selItem.id;setSelItemId(null);markBOChange();if(await archiveMenuItem(id))showToast('Archived','info');}}
          onClone={()=>cloneItem(selItem,menuItems,addMenuItem,updateMenuItem,markBOChange,showToast,setSelItemId)}
          onClose={()=>setSelItemId(null)}
          is86={eightySixIds.includes(selItem.id)} onToggle86={()=>toggle86(selItem.id)}
          menuItems={menuItems} addMenuItem={addMenuItem} updateMenuItem={updateMenuItem}
          markBOChange={markBOChange} showToast={showToast}
        />
      )}

      {movingCatId && (() => {
        const movingCat = menuCategories.find(c=>c.id===movingCatId);
        return movingCat ? (
          <MoveCatModal cat={movingCat} allCats={menuCategories.filter(c=>!c.isSpecial)}
            onSave={parentId=>{ updateCategory(movingCatId,{parentId}); markBOChange(); setMovingCatId(null); showToast(parentId?'Nested as subcategory':'Moved to root','success'); }}
            onClose={()=>setMovingCatId(null)}/>
        ) : null;
      })()}
      {editingCat && (
        <CatModal cat={editingCat} roots={roots}
          onSave={p=>{
            // 27 Sep 2026: only the fields changed in the form, compared against the values it
            // OPENED with (the category as it was when the editor opened), so a field another
            // window changed since is refused in plain words, never put back. "Updated" only
            // once it saved (a refusal shows its own red message).
            const opened = editingCat;
            setEditingCat(null);
            if (!Object.keys(p).length) return;
            markBOChange();
            Promise.resolve(updateCategory(opened.id, p, { opened })).then(r => { if (r?.ok) showToast('Updated','success'); });
          }}
          onDelete={()=>{const why=siteCategoryDeleteWords(editingCat.id,menuCategories,menuItems);if(why){showToast(why,'error');return;}removeCategory(editingCat.id);setSelCatId(null);setEditingCat(null);markBOChange();}}
          onClose={()=>setEditingCat(null)}/>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// LIST ITEM VIEW
// Table-style list showing items with variants nested inline.
// Each row: drag handle · name · type · price · mods · allergens
// Variant children are shown indented under their parent, always visible.
// ═══════════════════════════════════════════════════════════════════════════
function ListItemView({ items, menuItems, selItemId, setSelItemId, catColor, addMenuItem, updateMenuItem, markBOChange, showToast, eightySixIds, modifierGroupDefs }) {
  const [collapsedIds, setCollapsedIds] = useState(new Set()); // empty = all expanded by default
  const [dragIdx, setDragIdx]   = useState(null);
  const [overIdx, setOverIdx]   = useState(null);

  const variantsOf = (parentId) =>
    menuItems.filter(c => c.parentId === parentId && !c.archived)
      .sort(compareMenuItems);

  const toggleExpand = id =>
    setCollapsedIds(s => { const n=new Set(s); n.has(id)?n.delete(id):n.add(id); return n; });

  const reorder = (from, to) => {
    const arr = [...items];
    const [moved] = arr.splice(from,1);
    arr.splice(to, 0, moved);
    arr.forEach((item,i) => { if((item.sortOrder??999)!==i) updateMenuItem(item.id,{sortOrder:i}); });
    markBOChange();
  };

  const addVariant = (parentId, cat, allergens, currentCount) => {
    addMenuItem({ name:`New variant`, menuName:`New variant`, receiptName:`New variant`, kitchenName:`New variant`,
      type:'simple', parentId, cat, allergens:[...allergens], pricing:{base:0},
      assignedModifierGroups:[], assignedInstructionGroups:[], sortOrder:currentCount });
    markBOChange();
    setTimeout(()=>{
      const last = useStore.getState().menuItems.slice(-1)[0];
      if(last) setSelItemId(last.id);
    }, 30);
  };

  const typeLabel = t => ({ simple:'Simple', modifiable:'Options', variants:'Has variants', pizza:'Pizza', combo:'Combo', subitem:'Sub item' }[t] || t);
  const typeColor = t => ({ simple:'var(--t4)', modifiable:'var(--acc)', variants:'var(--grn)', pizza:'#f97316', combo:'#8b5cf6' }[t] || 'var(--t4)');

  return (
    <div style={{ flex:1, overflowY:'auto' }}>
      {/* Header row */}
      <div style={{ display:'grid', gridTemplateColumns:'28px 1fr 90px 80px 60px 50px', gap:0, padding:'6px 12px', borderBottom:'2px solid var(--bdr)', position:'sticky', top:0, background:'var(--bg1)', zIndex:5 }}>
        <div/>
        <div style={{ fontSize:15, fontWeight:800, color:'var(--t4)' }}>Item</div>
        <div style={{ fontSize:15, fontWeight:800, color:'var(--t4)' }}>Type</div>
        <div style={{ fontSize:15, fontWeight:800, color:'var(--t4)' }}>Price</div>
        <div style={{ fontSize:15, fontWeight:800, color:'var(--t4)' }}>Mods</div>
        <div style={{ fontSize:15, fontWeight:800, color:'var(--t4)' }}><Icon name="warn" size={11} /></div>
      </div>

      {items.length === 0 && (
        <div style={{ padding:'40px', textAlign:'center', color:'var(--t4)', fontSize:15 }}>No items, click + Item to add one</div>
      )}

      {items.map((item, i) => {
        const isSel    = selItemId === item.id;
        const is86     = eightySixIds.includes(item.id);
        const expanded = !collapsedIds.has(item.id);
        const variants = variantsOf(item.id);
        const hasVars  = variants.length > 0 || (item.type||'simple')==='variants';
        const price    = item.pricing?.base ?? item.price ?? 0;
        const fromP    = hasVars && variants.length > 0 ? Math.min(...variants.map(v=>v.pricing?.base??v.price??0)) : price;
        const modCount = (item.assignedModifierGroups||[]).length + (item.assignedInstructionGroups||[]).length;
        const allergCount = (item.allergens||[]).length;


        return (
          <div key={item.id}>
            {/* Drop zone above */}
            {overIdx === i && dragIdx !== i && dragIdx !== i-1 && (
              <div style={{ height:3, background:'var(--acc)', marginLeft:12, marginRight:12, borderRadius:2 }}/>
            )}

            {/* Main item row */}
            <div
              draggable
              onDragStart={e=>{setDragIdx(i);beginDrag(e,i);}}
              onDragOver={e=>{e.preventDefault();setOverIdx(i);}}
              onDrop={e=>{e.preventDefault();if(dragIdx!==null&&dragIdx!==i)reorder(dragIdx,i);setDragIdx(null);setOverIdx(null);}}
              onDragEnd={()=>{setDragIdx(null);setOverIdx(null);}}
              onClick={()=>setSelItemId(isSel?null:item.id)}
              style={{ display:'grid', gridTemplateColumns:'28px 1fr 90px 80px 60px 50px', gap:0, padding:'8px 12px', cursor:'pointer', alignItems:'center',
                background:isSel?'var(--acc-d)':is86?'var(--red-d)':'transparent',
                borderBottom:'1px solid var(--bdr)',
                opacity:dragIdx===i?.4:1,
                transition:'background .1s' }}>
              <span style={{ fontSize:15, color:'var(--t4)', cursor:'grab', textAlign:'center' }}>⠿</span>
              <div style={{ display:'flex', alignItems:'center', gap:8, minWidth:0 }}>
                {hasVars && (
                  <button onClick={e=>{e.stopPropagation();toggleExpand(item.id);}} style={{ minWidth:24, minHeight:24, borderRadius:4, border:'1px solid var(--bdr)', background:'var(--bg3)', cursor:'pointer', display:'flex', alignItems:'center', justifyContent:'center', fontSize:15, color:'var(--t4)', flexShrink:0, fontFamily:'inherit' }}>
                    {expanded?'▾':'▸'}
                  </button>
                )}
                <span style={{ fontSize:17, fontWeight:700, color:isSel?'var(--acc)':is86?'var(--red)':'var(--t1)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                  {item.menuName||item.name}
                </span>
                {is86 && <span style={{ fontSize:15, padding:'1px 4px', borderRadius:4, background:'var(--red-d)', color:'var(--red)', border:'1px solid var(--red-b)', flexShrink:0 }}>86</span>}
              </div>
              <span style={{ fontSize:15, fontWeight:600, color:typeColor(item.type||'simple') }}>{typeLabel(item.type||'simple')}</span>
              <span style={{ fontSize:15, fontWeight:700, color:catColor, fontFamily:'var(--font-mono)' }}>
                {hasVars && variants.length>0 ? `from ${money(fromP)}` : `${money(price)}`}
              </span>
              <span style={{ fontSize:15, color:modCount>0?'var(--acc)':'var(--t4)', fontWeight:modCount>0?700:400 }}>{modCount>0?`⊕ ${modCount}`:''}</span>
              <span style={{ fontSize:15, color:allergCount>0?'var(--red)':'var(--t4)' }}>{allergCount>0?allergCount:''}</span>
            </div>

            {/* Variant children — shown when parent is expanded */}
            {hasVars && expanded && (
              <div style={{ background:'var(--bg3)', borderBottom:'1px solid var(--bdr)' }}>
                {variants.map(v => {
                  const vp = v.pricing||{base:v.price||0};
                  const vSel = selItemId===v.id;
                  return (
                    <div key={v.id} onClick={e=>{e.stopPropagation();setSelItemId(vSel?null:v.id);}}
                      style={{ display:'grid', gridTemplateColumns:'28px 1fr 90px 80px 60px 50px', gap:0, padding:'6px 12px 6px 44px', cursor:'pointer', alignItems:'center',
                        background:vSel?'var(--acc-d)':'transparent', borderBottom:'1px solid var(--bdr)', transition:'background .1s' }}>
                      <div/>
                      <div style={{ display:'flex', alignItems:'center', gap:6, minWidth:0 }}>
                        <span style={{ fontSize:15, color:catColor, flexShrink:0 }}>└</span>
                        <input
                          style={{ fontSize:15, fontWeight:600, color:vSel?'var(--acc)':'var(--t1)', background:'transparent', border:'none', outline:'none', width:'100%', fontFamily:'inherit', cursor:'text' }}
                          value={v.menuName||v.name||''}
                          onClick={e=>e.stopPropagation()}
                          onChange={e=>{updateMenuItem(v.id,{menuName:e.target.value,name:e.target.value,receiptName:e.target.value,kitchenName:e.target.value});markBOChange();}}
                          placeholder="Variant name"
                        />
                      </div>
                      <span style={{ fontSize:15, color:'var(--t4)' }}>variant</span>
                      <div style={{ display:'flex', alignItems:'center', gap:2 }}>
                        <span style={{ fontSize:15, color:'var(--t4)', fontWeight:700 }}>{currencySymbol()}</span>
                        <input type="number" step="0.01" min="0" {...selectOnFocus}
                          style={{ fontSize:15, fontWeight:700, color:catColor, background:'transparent', border:'none', outline:'none', width:55, fontFamily:'inherit', cursor:'text' }}
                          value={vp.base!==undefined?vp.base:''}
                          onClick={e=>e.stopPropagation()}
                          onChange={e=>{updateMenuItem(v.id,{pricing:{...vp,base:parseFloat(e.target.value)||0},price:parseFloat(e.target.value)||0});markBOChange();}}
                          placeholder="0.00"
                        />
                      </div>
                      <span style={{ fontSize:15, color:(v.allergens||[]).length>0?'var(--red)':'var(--t4)' }}>
                        {(v.allergens||[]).length>0?(v.allergens||[]).length:''}
                      </span>
                      <button
                        onClick={async e => {
                          e.stopPropagation();
                          if (!confirm('Remove this variant?')) return;
                          const prevParentId = v.parentId;
                          updateMenuItem(v.id, { archived:true, parentId:null });
                          markBOChange();
                          const { error } = await archiveVariantRow(v.id);
                          if (error) {
                            // The row is untouched in the DB — it comes straight back on
                            // the next config load and every other till is still selling it.
                            updateMenuItem(v.id, { archived:false, parentId:prevParentId });
                            showToast(`"${v.menuName||v.name||'Variant'}" was NOT removed, it is still on sale. Check you're signed in, then try again`, 'error');
                            return;
                          }
                          showToast('Variant removed', 'info');
                        }}
                        style={{ minWidth:26,minHeight:26,borderRadius:4,border:'1px solid var(--red-b)',background:'var(--red-d)',color:'var(--red)',cursor:'pointer',fontSize:15,display:'flex',alignItems:'center',justifyContent:'center' }}>×</button>
                    </div>
                  );
                })}
                {/* Add variant row */}
                <div style={{ padding:'5px 12px 5px 44px' }}>
                  <button onClick={e=>{e.stopPropagation();addVariant(item.id, item.cat, item.allergens||[], variants.length);if(item.type!=='variants'){updateMenuItem(item.id,{type:'variants'});markBOChange();}}}
                    style={{ fontSize:15, fontWeight:600, color:catColor, background:'none', border:`1px dashed ${catColor}55`, borderRadius:7, padding:'3px 10px', cursor:'pointer', fontFamily:'inherit' }}>
                    + Add variant
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {/* Drag drop footer */}
      <div style={{ padding:'4px 12px', borderTop:'1px solid var(--bdr)', fontSize:15, color:'var(--t4)', background:'var(--bg1)' }}>
        Drag rows to reorder · click row to edit · expand ▾ to see/edit variants
      </div>
    </div>
  );
}


// ═══════════════════════════════════════════════════════════════════════════
// ITEMS LIBRARY
// Flat list of ALL items including variant sub-items. The central item store.
// Search, filter by type or category, click to edit, add new items.
// Sub-items (variants) always shown indented under their parent.

// ── Items Library ─────────────────────────────────────────────────────────────
// ── v5.5.813: recipe-derived cost for the Items list ─────────────────────────
// Returns { [menuItemId]: plateCost } once recipes + costing context load.
// `null` while loading so the UI can stay quiet rather than flashing "No recipe"
// on every row before the data arrives.
// v5.11.93 (multi site stock Drop 2, contract 3.1): the costs come from the database first
// (stock_plate_costs, the same figure the drainer and the reports use); a database before Drop 2
// answers needsUpdate and today's maths run instead. Any other refusal shows no cost, never a wrong one.
function useRecipeCosts() {
  const [costs, setCosts] = useState(null);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (isMock) { if (alive) setCosts({}); return; }
        const loc = tabVenue() || await getLocationId().catch(() => null);
        if (!loc || loc === 'loc-demo') { if (alive) setCosts({}); return; }
        const today = async () => {
          const [recRes, ctx] = await Promise.all([fetchRecipes(loc), buildCostingCtx(loc)]);
          const map = new Map();
          (recRes?.data || []).forEach(r => {
            if (r.recipeType !== 'MENU' || !r.menuItemId) return;
            const c = costRecipeWith(r, ctx);
            // 5.12.304: the plate is 1 portion (the recipe total over the portions it makes)
            if (c && !c.error && Number.isFinite(c.plateCost)) map.set(String(r.menuItemId), c.plateCost);
          });
          return { data: map, error: null };
        };
        const read = await costOrFallback(() => readPlateCostMap(stockApi, loc), today);
        if (!alive) return;
        // 5.12.213: a package (combo) has no recipe of its own: cost it from the products in it, the
        // same rule as the Multi site menu (5.12.207). A product in it with no recipe keeps "No recipe".
        const map = read.data instanceof Map ? new Map(read.data) : new Map();
        try { await addPackageCosts(loc, map); } catch { /* packages stay "No recipe" */ }
        if (!alive) return;
        setCosts(Object.fromEntries(map));
      } catch { if (alive) setCosts({}); }
    })();
    return () => { alive = false; };
  }, []);
  return costs;
}

// Category glyph — the category's emoji, or a neutral initial tile when it has
// none (a real placeholder instead of the 🍽 cutlery emoji, which read as a
// deliberate icon). Handoff marker 3.
function CatGlyph({ cat, size = 20 }) {
  if (cat?.icon) return <span style={{ flexShrink: 0, width: size, display: 'flex', justifyContent: 'center' }}><EmojiIcon value={cat.icon} fallback="utensils" size={Math.round(size * 0.75)} /></span>;
  return (
    <span style={{
      flexShrink: 0, width: size, height: size, borderRadius: 6, background: 'var(--bg3)',
      color: 'var(--t3)', fontSize: size * 0.52, fontWeight: 800,
      display: 'flex', alignItems: 'center', justifyContent: 'center',
    }}>{(cat?.label || '?').charAt(0).toUpperCase()}</span>
  );
}

function ItemsLibrary({ openItem = null } = {}) {
  const { menuItems, menuCategories, addMenuItem, updateMenuItem, archiveMenuItem,
          eightySixIds, toggle86, markBOChange, showToast, taxRates, taxProfiles, venueDefaultTaxProfileId, menuLoading } = useStore();

  const recipeCosts = useRecipeCosts();          // v5.5.813 — B7 COST + GP%
  const [hovRow, setHovRow] = useState(null);
  const [bulkTaxId, setBulkTaxId] = useState(''); // v5.5.961 — bulk tax fix-up strip
  const [bulkRun, setBulkRun] = useState(null);   // 27 Sep 2026: { done, total } while a tax strip saves
  // 27 Sep 2026 (the tax root cause port): the rate strip's words after a run (lib/bulkTax.js),
  // its Stop, and this venue's own rates (another venue's are never offered or computed with).
  const [bulkTaxResult, setBulkTaxResult] = useState('');
  const bulkTaxStop = useRef(false);
  const ownTaxRates = useMemo(() => venueRatesOf(taxRates), [taxRates]);
  const [bulkProfileId, setBulkProfileId] = useState(''); // v5.7.34 — bulk tax profile apply
  const [bulkScope, setBulkScope] = useState('');           // v5.9.54 — bulk sharing (local/shared/global)
  const [bulkScopeRun, setBulkScopeRun] = useState(null);   // { done, total } while it runs
  const [bulkScopeOpen, setBulkScopeOpen] = useState(false);  // 19 Dec 2026: the strip opens from the toolbar
  const [openVars, setOpenVars] = useState(() => new Set());  // 19 Dec 2026: products whose sizes are shown
  const [bulkResend, setBulkResend] = useState(false);       // v5.9.57 — re-send products already at that level
  // v5.9.58: shared products from the organisation's OTHER venues that have no copy here yet.
  const [missingShared, setMissingShared] = useState(null);   // null = not asked yet
  // 15 Dec 2026 (rule 12): shared products this venue has its own item of the same name for. A
  // share never copies them here, so they are not offered for Pull; one plain line says why.
  const [heldShared, setHeldShared] = useState([]);
  const [heldOpen, setHeldOpen] = useState(false);
  const [pullRun, setPullRun] = useState(null);
  useEffect(() => {
    let alive = true;
    const loc = tabVenue();
    if (!loc) { setMissingShared([]); setHeldShared([]); return undefined; }
    readSharedMastersMissingAt(loc)
      .then((r) => { if (alive) { setMissingShared(r.missing); setHeldShared(r.held); } })
      .catch(() => { if (alive) { setMissingShared([]); setHeldShared([]); } });
    return () => { alive = false; };
  }, [menuItems.length]);
  const bulkScopeStop = useRef(false);

  // Ex-VAT net selling price — the same basis Inventory → Reports → Recipe GP
  // uses, so GP% can never disagree between the two screens.
  const netSell = useCallback((mi) => {
    const gross = mi?.pricing?.base ?? mi?.price ?? null;
    if (gross == null) return null;
    let taxRateId = mi.taxRateId ?? null;
    let taxOverrides = mi.taxOverrides ?? {};
    if (!taxRateId && mi.parentId) {
      const p = menuItems.find(x => String(x.id) === String(mi.parentId));
      if (p) { taxRateId = p.taxRateId ?? null; if (!Object.keys(taxOverrides).length) taxOverrides = p.taxOverrides ?? {}; }
    }
    return netOf(gross, resolveTaxRate({ taxRateId, taxOverrides }, ownTaxRates, 'dine-in'));
  }, [menuItems, ownTaxRates]);

  const [search,     setSearch]     = useState('');
  const [typeFilter, setTypeFilter] = useState('all');
  const [catFilter,  setCatFilter]  = useState('all');
  // 15 Dec 2026: an item opened from the "used by more than one item" notice opens in the editor
  // on the right. Each Open mounts this tab afresh (MenuManager keys it), so no filter hides it.
  const [selItemId,  setSelItemId]  = useState(() => openItem?.id || null);
  const [showArchived, setShowArchived] = useState(false);
  // v5.9.64: archived rows live in the database, not in the boot load. Load them when
  // the view opens (and once for the badge), merging without touching live rows.
  const [archivedLoading, setArchivedLoading] = useState(false);
  useEffect(() => {
    let alive = true;
    setArchivedLoading(true);
    Promise.resolve(useStore.getState().loadArchivedMenuItems?.()).finally(() => { if (alive) setArchivedLoading(false); });
    return () => { alive = false; };
  }, [showArchived]);

  const allCats = useMemo(() => menuCategories.filter(c=>!c.isSpecial), [menuCategories]);

  const typeLabel = t => ({ simple:'Simple', modifiable:'Options', variants:'Has variants', pizza:'Pizza', combo:'Combo', subitem:'Sub item' }[t]||t);
  const typeColor = t => ({ simple:'var(--t4)', modifiable:'var(--acc)', variants:'var(--grn)', pizza:'#f97316', combo:'#8b5cf6' }[t]||'var(--t4)');

  const archivedCount = useMemo(() => menuItems.filter(i => i.archived && !i.parentId).length, [menuItems]);

  // All top-level items, filtered and sorted by category then sortOrder
  const parents = useMemo(() => {
    if (showArchived) {
      let items = menuItems.filter(i => i.archived && !i.parentId);
      if (search.trim()) { const q=search.toLowerCase(); items=items.filter(i=>(i.menuName||i.name||'').toLowerCase().includes(q)); }
      return items.sort((a,b)=>(a.menuName||a.name||'').localeCompare(b.menuName||b.name||''));
    }
    // Sub-items view: show all sub-items (no parentId filter)
    let items = typeFilter === 'subitem'
      ? menuItems.filter(i => !i.archived && i.type === 'subitem')
      : menuItems.filter(i => !i.archived && !i.parentId);
    if (search.trim()) {
      const q = search.toLowerCase();
      items = items.filter(i => (i.menuName||i.name||'').toLowerCase().includes(q) || (i.description||'').toLowerCase().includes(q));
    }
    if (typeFilter !== 'all') items = items.filter(i => (i.type||'simple') === typeFilter);
    if (catFilter !== 'all')  items = items.filter(i => i.cat===catFilter||(i.cats||[]).includes(catFilter));
    // Sort by subGroup then sortOrder for sub-items, otherwise category order
    if (typeFilter === 'subitem') {
      return items.sort((a,b) => {
        const ga = a.subGroup||'', gb = b.subGroup||'';
        if (ga !== gb) return ga.localeCompare(gb);
        return compareMenuItems(a, b);
      });
    }
    return items.sort((a,b) => {
      const ca = allCats.findIndex(c=>c.id===a.cat);
      const cb = allCats.findIndex(c=>c.id===b.cat);
      if (ca !== cb) return ca-cb;
      return compareMenuItems(a, b);
    });
  }, [menuItems, allCats, search, typeFilter, catFilter, showArchived]);

  const variantsOf = pid => menuItems.filter(c=>c.parentId===pid&&!c.archived).sort(compareMenuItems);
  const totalVariants = menuItems.filter(i=>!i.archived&&i.parentId).length;

  const addNewItem = () => {
    // v5.5.915: no arbitrary default category. It used to fall back to whichever root category
    // happened to be FIRST, so adding a product from the "All" view silently filed it under
    // something unrelated and nobody noticed until it turned up on the wrong screen. Adding
    // while a category is selected still lands in that category — that is the context you are
    // working in, not a guess — but from "All" the primary category is now left empty to choose.
    const defCat = catFilter!=='all' ? catFilter : '';
    // v5.5.949: auto-pick a free name — same dead-end fix as the Menus-tab addItem.
    const freshName = (() => { let n='New item', i=2; while (findDuplicateProductName(menuItems, n)) n=`New item ${i++}`; return n; })();
    const created = addMenuItem({ name:freshName, menuName:freshName, receiptName:freshName, kitchenName:freshName,
      type:'simple', cat:defCat, allergens:[], pricing:{base:0},
      assignedModifierGroups:[], assignedInstructionGroups:[], cats:[], sortOrder:999 });
    if (!created) { window.alert(nameTakenWords(freshName, findDuplicateProductName(useStore.getState().menuItems, freshName))); return; }
    markBOChange();
    setTimeout(()=>{ const last=useStore.getState().menuItems.slice(-1)[0]; if(last) setSelItemId(last.id); }, 30);
  };

  const addNewSpacer = () => {
    const defCat = catFilter!=='all' ? catFilter : (allCats.find(c=>!c.parentId)?.id||'');
    addMenuItem({ name:'Spacer', menuName:'', receiptName:'', kitchenName:'',
      type:'spacer', cat:defCat, allergens:[], pricing:{base:0},
      assignedModifierGroups:[], assignedInstructionGroups:[], cats:[], sortOrder:999,
      visibility:{ pos:true, kiosk:false, online:false, onlineDelivery:false } });
    markBOChange();
  };

  const addVariant = (parentId, cat, allergens, count) => {
    addSizeTo((menuItems || []).find(i => i.id === parentId), { name:'New variant', menuName:'New variant', receiptName:'New variant', kitchenName:'New variant',
      type:'simple', parentId, cat, allergens:[...allergens], pricing:{base:0},
      assignedModifierGroups:[], assignedInstructionGroups:[], sortOrder:count }, menuItems, addMenuItem, updateMenuItem);
    markBOChange();
    setTimeout(()=>{ const last=useStore.getState().menuItems.slice(-1)[0]; if(last) setSelItemId(last.id); }, 30);
  };

  const selItem = menuItems.find(i=>i.id===selItemId);

  // v5.5.813: ITEM · TYPE · PRICE · COST · GP% · MODS · ⚠ (handoff B5/B7 widths).
  // The handoff's mock had no Back Office sidebar; here the detail panel eats the
  // width the money columns were meant to fill. So COST + GP% show only while the
  // panel is closed — the list stays readable instead of scrolling sideways.
  const hdrSt = { fontSize:15, fontWeight:800, color:'var(--t4)' };
  const showMoney = !selItem;
  // v5.9.61: a Sharing column (Local / Shared / Global) sits before Type. Peter, 24 Sep:
  // "add the status in the main list in a new column in front of type".
  const COL   = showMoney
    ? '26px minmax(200px,1fr) 84px 100px 92px 84px 72px 88px 46px'
    : '26px minmax(150px,1fr) 84px 96px 88px 84px 44px';
  const SCOPE_PILL = {
    local:  { label: 'Local',  color: 'var(--t4)',  bg: 'transparent',                                   border: 'var(--bdr)' },
    shared: { label: 'Shared', color: 'var(--amber, #F5A623)', bg: 'color-mix(in srgb, var(--amber, #F5A623) 12%, transparent)', border: 'color-mix(in srgb, var(--amber, #F5A623) 45%, transparent)' },
    global: { label: 'Global', color: 'var(--grn, #2f8f4e)',   bg: 'var(--grn-d, rgba(47,143,78,.12))',  border: 'color-mix(in srgb, var(--grn, #2f8f4e) 45%, transparent)' },
  };
  const numSt = { fontVariantNumeric:'tabular-nums' };

  return (
    <div style={{ display:'flex', height:'100%', overflow:'hidden' }}>

      {/* ── Left: items list ──────────────────────────────────────── */}
      <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden', borderRight: selItem ? '1px solid var(--bdr)' : 'none' }}>

        {/* Toolbar */}
        <div style={{ padding:'10px 12px', borderBottom:'1px solid var(--bdr)', display:'flex', gap:8, alignItems:'center', flexWrap:'wrap', flexShrink:0 }}>
          <div style={{ position:'relative', flex:1, minWidth:160 }}>
            <span style={{ position:'absolute',left:9,top:'50%',transform:'translateY(-50%)',fontSize:15,color:'var(--t4)', display:'flex' }}><Icon name="search" size={14} /></span>
            <input style={{ ...inp, paddingLeft:28 }} value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search all items…"/>
          </div>
          <select value={typeFilter} onChange={e=>setTypeFilter(e.target.value)} style={{ ...inp, width:'auto', cursor:'pointer', fontSize:15 }}>
            <option value="all">All types</option>
            <option value="simple">Simple</option>
            <option value="modifiable">Options (modifiable)</option>
            <option value="variants">Has variants</option>
            <option value="subitem">⊕ Sub items</option>
          </select>
          <select value={catFilter} onChange={e=>setCatFilter(e.target.value)} style={{ ...inp, width:'auto', cursor:'pointer', fontSize:15 }}>
            <option value="all">All categories</option>
            {allCats.map(c=><option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
          <button onClick={()=>{setShowArchived(v=>!v);setSelItemId(null);}} style={{ padding:'7px 12px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:showArchived?'var(--red-d)':'var(--bg3)', border:`1px solid ${showArchived?'var(--red-b)':'var(--bdr)'}`, color:showArchived?'var(--red)':'var(--t3)', fontSize:15, fontWeight:showArchived?700:400, flexShrink:0 }}>
            {showArchived ? '← Back to active' : `Archived${archivedCount>0?` (${archivedCount})`:''}${archivedLoading ? '…' : ''}`}
          </button>
          {!showArchived && (
            <button type="button" aria-expanded={bulkScopeOpen} onClick={()=>setBulkScopeOpen(v=>!v)} title="Set Local, Shared or Global on every product in view"
              style={{ padding:'7px 12px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:bulkScopeOpen?'var(--acc-d)':'var(--bg3)', border:`1px solid ${bulkScopeOpen?'var(--acc-b)':'var(--bdr)'}`, color:bulkScopeOpen?'var(--acc)':'var(--t3)', fontSize:15, fontWeight:600, flexShrink:0 }}>
              Sharing quick apply
            </button>
          )}
          {!showArchived && <button onClick={addNewItem} style={{ padding:'7px 14px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--acc)', border:'none', color:'#0b0c10', fontSize:15, fontWeight:700, flexShrink:0 }}>+ Item</button>}
          <span data-testid="items-count" style={{ fontSize:15, color:'var(--t4)', flexShrink:0, whiteSpace:'nowrap' }}>{parents.length} items · {totalVariants} sizes</span>
        </div>

        {/* v5.5.961: bulk tax fix-up. Peter priced the whole menu BEFORE creating tax
            rates, so every item sat with no rate and fixing them one-by-one through the
            editor's Tax tab was unworkable. This strip appears only while items are
            missing a rate: pick one, apply to all the gaps in a click. Items that
            already have a rate are never touched.
            27 Sep 2026 (Peter: "I have re applied Tax to all products but thats wrong please
            chase"): it offered whatever rates the page held (at Leeds, Train Station's). Now:
            this venue's own live rates only; a product holding another venue's rate, or one of
            this venue's that is switched off, counts as having none; sizes follow their
            product; shared copies take their master's rate (lib/bulkTax.js). The menu is read
            fresh first (store loadVenueMenu), and each product's rate is saved on its own
            through the compare and set writer, checked against the rate the plan started from
            (store applyBulkTaxRates): a rate set somewhere else meanwhile is left and named.
            Every save is awaited and the words say "saved on X of N". With no rates at all it
            says so, and lists the products either way. */}
        {!showArchived && (() => {
          const loc = tabVenue();
          const locKey = loc || 'this-venue';
          const taggedOwn = ownTaxRates.map(r => ({ ...r, locationId: locKey }));
          // 5.12.99 (Peter, Mozz Sandy, 25 Nov 2026): a venue whose default is a real tax profile
          // charges every product with no rate of its own through it. "14 products have no tax
          // rate" was untrue there, and Apply would have put an old style rate (7.45%) in front of
          // the profile (8.45%) on every one. Nothing to fill, so nothing is offered.
          const onProfiles = venueRunsOnProfiles({ taxProfiles: (taxProfiles || []).filter(p => p.active !== false), taxRates: taggedOwn, venueDefaultProfileId: venueDefaultTaxProfileId, isMirror: isLegacyMirror });
          const found = productsWithoutOwnRate(menuItems, taggedOwn, locKey);
          const noRate = onProfiles ? { ...found, all: [] } : found;
          // A venue whose tax is set up as tax profiles charges through them (a US venue is never
          // seeded with rates on purpose), so "no rates" is not a fault there.
          const hasProfiles = (taxProfiles || []).length > 0 || !!venueDefaultTaxProfileId;
          const ukVenue = String(getActiveCurrencyCode() || 'GBP').toUpperCase() === 'GBP';
          // 5.12.57: each country is pointed at its own seed (US: type the rate, then Seed US rates).
          const tw = activeTaxWords();
          const taxMenu = tw.us ? 'Tax' : 'Tax & VAT';
          if (!taggedOwn.length && hasProfiles && !bulkTaxResult) return null;
          if (noRate.all.length === 0 && noRate.foreignOverride.length === 0 && !bulkTaxResult) return null;
          const overrideNote = noRate.foreignOverride.length > 0 && (
            <span style={{ fontSize:15, color:'var(--amber, #F5A623)', flexBasis:'100%' }}>
              {noRate.foreignOverride.length} product{noRate.foreignOverride.length === 1 ? ' has' : 's have'} an order type tax rate that is not one of this venue's live rates ({noRate.foreignOverride.slice(0, 5).map(i => i.menuName || i.name || 'Item').join(', ')}{noRate.foreignOverride.length > 5 ? '…' : ''}). The POS ignores it and use the product's own rate: open {noRate.foreignOverride.length === 1 ? 'it' : 'them'} and pick this venue's rate.
            </span>
          );
          const foreignIds = new Set(noRate.foreign.map(i => i.id));
          const inactiveIds = new Set(noRate.inactive.map(i => i.id));
          const listNames = noRate.all.length > 0 && (
            <details style={{ fontSize:15, color:'var(--t3)', flexBasis:'100%' }}>
              <summary style={{ cursor:'pointer' }}>Show {noRate.all.length === 1 ? 'it' : `all ${noRate.all.length}`}</summary>
              <div style={{ marginTop:4, lineHeight:1.7, maxHeight:140, overflowY:'auto' }}>
                {noRate.all.slice(0, 200).map(i => `${i.menuName || i.name || 'Item'}${foreignIds.has(i.id) ? " (another venue's rate)" : ''}${inactiveIds.has(i.id) ? ' (an inactive rate)' : ''}${isSharedCopy(i) ? ' (shared)' : ''}`).join(', ')}{noRate.all.length > 200 ? '…' : ''}
              </div>
            </details>
          );
          if (noRate.all.length && !taggedOwn.length) {
            return (
              <div style={{ padding:'8px 12px', borderBottom:'1px solid var(--bdr)', background:'var(--red-d)', display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', flexShrink:0 }}>
                <span style={{ fontSize:15, fontWeight:800, color:'var(--red)' }}><Icon name="warn" size={13} style={{ display:'inline-block', verticalAlign:'-2px', marginRight:4 }} />{NO_VENUE_RATES}, so {noRate.all.length} product{noRate.all.length === 1 ? '' : 's'} record no {ukVenue ? 'VAT' : tw.sales}. Open {taxMenu} and {ukVenue ? 'press Seed UK rates' : tw.us ? 'set up tax profiles, or type the rate under US Sales Tax and press Seed US rates' : 'add its rates'}.</span>
                {listNames}
              </div>
            );
          }
          const running = !!bulkRun;
          const offered = taggedOwn.filter(t => t.active !== false);
          const chosen = offered.find(r => r.id === bulkTaxId);
          // Second review (27 Sep 2026): "charged the venue default" only when there is one. With no
          // live rate flagged default, resolveTaxRate finds nothing and those products record NO VAT.
          const defaultRate = offered.find(r => r.isDefault || r.is_default);
          const whyWords = [
            noRate.foreign.length ? `${noRate.foreign.length} carry another venue's rate` : '',
            noRate.inactive.length ? `${noRate.inactive.length} ${noRate.inactive.length === 1 ? 'is' : 'are'} on an inactive rate` : '',
          ].filter(Boolean).join(', ');
          // Review (27 Sep 2026): at a venue that also has tax profiles, a product with no rate
          // charges through them, and a rate set here comes before the category and venue profile.
          const untilWords = hasProfiles
            ? 'This venue also has tax profiles: until a rate is set, they charge through those. A rate set here comes before the category and venue profiles.'
            : defaultRate
              ? `Until set, they are charged the venue default (${defaultRate.name}).`
              : `No rate here is set as the default, so until set they record NO ${ukVenue ? 'VAT' : tw.sales}. Set a default in ${taxMenu}.`;
          const go = async () => {
            if (!chosen || running || menuLoading) return;
            // This tab's copy of the menu can be hours old, and another tab, device, Tax & VAT or a
            // fix by hand may have set a rate since. Read the menu fresh and plan from THAT; nothing
            // is written when the read did not land on screen.
            let refreshed = 0;
            if (loc && !isMock) {
              const before = useStore.getState().menuItems;
              let fresh = null;
              try { fresh = await loadVenueMenu(loc); } catch (e) { fresh = { ok: false, error: e }; }
              if (!fresh?.applied || !Array.isArray(fresh.read?.menuItems) || !Array.isArray(fresh.read?.taxRates)) {
                showToast(`Nothing was changed: this venue's products could not be read again first (${fresh?.error?.message || fresh?.read?.error?.message || 'no answer'}). Try again.`, 'error', 9000);
                return;
              }
              refreshed = taxRefreshed(before, useStore.getState().menuItems);
            }
            const st = useStore.getState();
            const ownNow = venueRatesOf(st.taxRates).map(r => ({ ...r, locationId: locKey }));
            const pick = ownNow.find(r => r.id === bulkTaxId && r.active !== false);
            if (!pick) { showToast(`Nothing was changed: ${chosen.name} is not one of this venue's live rates any more. Pick again.`, 'error', 9000); return; }
            const planItems = st.menuItems;
            const copies = productsWithoutOwnRate(planItems, ownNow, locKey).all.filter(isSharedCopy);
            let copyRates = new Map();
            if (copies.length && loc && !isMock) {
              try { copyRates = await masterTaxRatesForCopies(copies, loc); }
              catch (e) { showToast(`Nothing was changed: the shared products' masters could not be read (${e?.message || e}).`, 'error', 9000); return; }
            }
            const plan = planBulkTax({ items: planItems, rates: ownNow, locationId: locKey, chosenRateId: pick.id, copyRates });
            if (!plan.assign.length) { setBulkTaxResult(bulkTaxWords({ result: { ok: [], failed: [], changed: [], total: 0 }, skipped: plan.skipped, refreshed })); return; }
            const viaMaster = plan.assign.filter(a => a.via === 'master').length;
            const masterWords = viaMaster ? `; ${viaMaster} shared product${viaMaster === 1 ? ' takes its' : 's take their'} master's rate` : '';
            const profileWords = hasProfiles ? ' A rate set here comes before this venue\'s tax profiles.' : '';
            if (!window.confirm(`Set a tax rate on ${plan.assign.length} product${plan.assign.length === 1 ? '' : 's'} with none here? ${pick.name} for this venue's own products; variants take their product's rate${masterWords}.${profileWords}`)) return;
            bulkTaxStop.current = false;
            setBulkTaxResult('');
            setBulkRun({ done: 0, total: plan.assign.length });
            // No try/finally here: the React Compiler lint skips a whole component that has one.
            let result;
            try {
              result = await useStore.getState().applyBulkTaxRates({
                assign: plan.assign, ownRateIds: plan.ownRateIds,
                onProgress: (p) => setBulkRun({ done: p.done, total: p.total }),
                shouldStop: () => bulkTaxStop.current,
              });
            } catch (err) {
              // Never "saved" on a throw: every row counts as not saved, with the reason.
              const why = err?.message || String(err);
              result = { ok: [], failed: plan.assign.map((a) => ({ ...a, error: why })), changed: [], total: plan.assign.length, notTried: 0, stopped: false };
            }
            setBulkRun(null);
            const words = bulkTaxWords({ result, skipped: plan.skipped, rateName: pick.name, rates: ownNow, refreshed });
            if (result.failed.length) reportSave('bulk tax rate', new Error(words));
            setBulkTaxResult(words);
            showToast(words, result.failed.length || result.notTried ? 'error' : (plan.skipped.length || result.changed.length ? 'info' : 'success'), 12000);
          };
          return (
            <div style={{ padding:'8px 12px', borderBottom:'1px solid var(--bdr)', background:'color-mix(in srgb, var(--amber, #F5A623) 12%, transparent)', display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', flexShrink:0 }}>
              {noRate.all.length > 0 && <>
                <span style={{ fontSize:15, fontWeight:700, color:'var(--amber, #F5A623)' }}><Icon name="warn" size={13} style={{ display:'inline-block', verticalAlign:'-2px', marginRight:4 }} />{noRate.all.length} product{noRate.all.length===1?' has':'s have'} no tax rate here{whyWords ? ` (${whyWords})` : ''}. {untilWords}</span>
                <select value={bulkTaxId} disabled={running} onChange={e=>setBulkTaxId(e.target.value)} style={{ ...inp, width:'auto', fontSize:15, cursor:'pointer' }}>
                  <option value="">Pick a rate</option>
                  {offered.map(t=><option key={t.id} value={t.id}>{formatRateLabel(t)}{(t.isDefault || t.is_default) ? ' (default)' : ''}</option>)}
                </select>
                {running ? (
                  <>
                    <span style={{ fontSize:15, color:'var(--t3)' }}>Saving… {bulkRun.done} of {bulkRun.total}</span>
                    <button onClick={()=>{ bulkTaxStop.current = true; }} style={{ padding:'6px 12px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr)', color:'var(--t2)', fontSize:15, fontWeight:700 }}>Stop</button>
                  </>
                ) : (
                  <button disabled={!chosen || menuLoading} onClick={go}
                    style={{ padding:'6px 14px', borderRadius:8, cursor:chosen?'pointer':'not-allowed', fontFamily:'inherit', background:chosen?'var(--acc)':'var(--bg3)', border:'none', color:chosen?'#0b0c10':'var(--t4)', fontSize:15, fontWeight:800 }}>
                    Apply to all {noRate.all.length}
                  </button>
                )}
                <span style={{ fontSize:15, color:'var(--t4)' }}>Only fills the gaps: products with one of this venue's rates are untouched.</span>
                {listNames}
              </>}
              {overrideNote}
              {bulkTaxResult && (
                <span style={{ fontSize:15, color:'var(--t2)', flexBasis:'100%', display:'flex', gap:8, alignItems:'center' }}>
                  {bulkTaxResult}
                  <button onClick={()=>setBulkTaxResult('')} style={{ padding:'2px 8px', borderRadius:6, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr)', color:'var(--t3)', fontSize:15 }}>OK</button>
                </span>
              )}
            </div>
          );
        })()}

        {/* v5.9.58: a venue that is missing shared products from its organisation can pull
            them. A NEW venue is offered every Shared/Global product at once; an older one
            is offered whatever it never received. Each master is re-sent by its owner. */}
        {Array.isArray(missingShared) && missingShared.length > 0 && (
          <div style={{ padding:'4px 12px', borderBottom:'1px solid var(--bdr)', background:'color-mix(in srgb, var(--amber, #F5A623) 12%, transparent)', display:'flex', alignItems:'center', gap:10, flexWrap:'nowrap', flexShrink:0, minWidth:0 }}>
            <span style={{ fontSize:15, fontWeight:700, color:'var(--amber, #F5A623)' }}>
              {missingShared.length} shared product{missingShared.length===1?'':'s'} from your other venues {missingShared.length===1?'is':'are'} not here yet
            </span>
            {pullRun ? (
              <span style={{ fontSize:15, color:'var(--t3)' }}>Pulling… {pullRun.done} of {pullRun.total}</span>
            ) : (
              <button onClick={async ()=>{
                const loc = tabVenue();
                // 27 Sep 2026: a copy maps its tax rate to this venue's by name as it arrives; with
                // no rates here it arrives with none (Leeds, Preston, Headingly, Huddersfield). Say so
                // first. Seeding rates later maps them (Tax & VAT, lib/db.js mapCopiesTaxFromMasters).
                // 5.12.57: a US venue is pointed at its own seed, in its own words.
                const tw = activeTaxWords();
                const noRatesWords = !isMock && !ownTaxRates.length
                  ? ' WARNING: this venue has no tax rates yet, so the copies arrive with none and record no '
                    + (tw.us ? 'sales tax until you type the rate under US Sales Tax and press Seed US rates in Tax' : 'VAT until you press Seed UK rates in Tax & VAT')
                    + ' (they then take their master\'s rate).'
                  : '';
                if (!loc || !window.confirm(`Copy ${missingShared.length} shared product${missingShared.length===1?'':'s'} into this venue, with their categories and modifier groups? Runs one product at a time.${noRatesWords}`)) return;
                setPullRun({ done: 0, total: missingShared.length });
                const result = await pullSharedProductsTo(loc, { onProgress: (p) => setPullRun({ done: p.done, total: p.total }) });
                setPullRun(null);
                useStore.getState().markBOChange?.();
                useStore.getState().showToast?.(bulkScopeWords(result, 'shared'), result.failed.length ? 'error' : (result.nameTaken?.length ? 'warning' : 'success'), result.nameTaken?.length ? 9000 : undefined);
                setMissingShared([]);
              }} style={{ padding:'6px 14px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--acc)', border:'none', color:'#0b0c10', fontSize:15, fontWeight:800 }}>
                Pull them into this venue
              </button>
            )}
            <span style={{ fontSize:15, color:'var(--t4)', flex:1, minWidth:0, whiteSpace:'nowrap', overflow:'hidden', textOverflow:'ellipsis' }}>{missingShared.slice(0,4).map(m=>m.menu_name||m.name).join(', ')}{missingShared.length>4?'…':''}</span>
            {heldShared.length > 0 && (
              <button type="button" aria-expanded={heldOpen} onClick={()=>setHeldOpen(v=>!v)} style={{ flexShrink:0, minHeight:40, padding:'0 12px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:700, background:'var(--bg1)', border:'1px solid var(--bdr)', color:'var(--t2)', whiteSpace:'nowrap' }}>
                {heldOpen ? 'Hide' : `${heldShared.length} not copied (same name)`}
              </button>
            )}
          </div>
        )}
        {heldShared.length > 0 && Array.isArray(missingShared) && missingShared.length > 0 && heldOpen && (
          <div style={{ padding:'6px 12px', borderBottom:'1px solid var(--bdr)', fontSize:15, color:'var(--t3)', flexShrink:0 }}>{heldByNameWords(heldShared)}</div>
        )}
        {heldShared.length > 0 && !(Array.isArray(missingShared) && missingShared.length > 0) && <OneLineNote text={heldByNameWords(heldShared)} />}

        {/* v5.9.54: bulk SHARING. Peter, 23 Sep 2026: "we need a way to bulk set the
            sharing status's of products". Targets are the top-level products in the
            current view (category and search filters apply), never sizes or sub-items.
            It runs ONE product at a time (lib/bulkScope) because promoting copies a
            product to every peer venue and auto-promotes its category first; two at
            once would race on the same category. */}
        {!showArchived && (bulkScopeOpen || bulkScopeRun) && (() => {
          const targets = bulkScope ? bulkScopeTargets(parents, bulkScope, { includeSame: bulkResend }) : [];
          // v5.9.60: say the whole picture. Peter, 24 Sep: Hot drinks had 6 products, the
          // strip said "3" for Global and "5" for Shared, because it only counted what
          // would CHANGE. True, but it read as a bug.
          const inView = bulkScope ? parents.filter((i) => i && !i.archived && !i.parentId && !isOptionOnlyItem(i)).length : 0;
          const already = bulkScope ? parents.filter((i) => i && !i.archived && !i.parentId && !isOptionOnlyItem(i) && (i.scope || 'local') === bulkScope).length : 0;
          const running = !!bulkScopeRun;
          const go = async () => {
            if (!bulkScope || !targets.length || running) return;
            if (!window.confirm(bulkResend && bulkScope !== 'local' ? bulkScopeResendWords(targets.length, bulkScope) : bulkScopeConfirmWords(targets.length, bulkScope))) return;
            bulkScopeStop.current = false;
            setBulkScopeRun({ done: 0, total: targets.length });
            const result = await runBulkScope({ targets, scope: bulkScope, setScope: setMenuItemScope,
              onProgress: (p) => setBulkScopeRun({ done: p.done, total: p.total }),
              shouldStop: () => bulkScopeStop.current });
            // 27 Sep 2026: setMenuItemScope has saved each product's sharing; this saves the same
            // field through the compare and set writer (only the scope, never the whole row).
            await bulkUpdateMenuItems(result.ok.map(it => ({ id: it.id, patch: { scope: bulkScope } })));
            for (const f of result.failed) reportSave('bulk item scope', new Error(`${f.item.menuName || f.item.name}: ${f.error}`));
            setBulkScopeRun(null);
            useStore.getState().markBOChange?.();
            useStore.getState().showToast?.(bulkScopeWords(result, bulkScope), result.failed.length ? 'error' : (result.nameTaken?.length ? 'warning' : 'success'), result.nameTaken?.length ? 9000 : undefined);
          };
          return (
            <div style={{ padding:'8px 12px', borderBottom:'1px solid var(--bdr)', background:'color-mix(in srgb, var(--acc) 6%, transparent)', display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', flexShrink:0 }}>
              <span style={{ fontSize:15, fontWeight:700, color:'var(--t2)' }}>Set sharing for every product in view</span>
              <select value={bulkScope} disabled={running} onChange={e=>setBulkScope(e.target.value)} style={{ ...inp, width:'auto', fontSize:15, cursor:'pointer' }}>
                <option value="">Pick a sharing level</option>
                <option value="local">Local · this venue only</option>
                <option value="shared">Shared · every venue in the org, each can override</option>
                <option value="global">Global · managed centrally, no overrides</option>
              </select>
              {running ? (
                <>
                  <span style={{ fontSize:15, color:'var(--t3)' }}>Applying… {bulkScopeRun.done} of {bulkScopeRun.total}</span>
                  <button onClick={()=>{ bulkScopeStop.current = true; }} style={{ padding:'6px 12px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr)', color:'var(--t2)', fontSize:15, fontWeight:700 }}>Stop after this one</button>
                </>
              ) : (
                <button disabled={!bulkScope || !targets.length} onClick={go}
                  style={{ padding:'6px 14px', borderRadius:8, cursor:(bulkScope&&targets.length)?'pointer':'not-allowed', fontFamily:'inherit', background:(bulkScope&&targets.length)?'var(--acc)':'var(--bg3)', border:'none', color:(bulkScope&&targets.length)?'#0b0c10':'var(--t4)', fontSize:15, fontWeight:800 }}>
                  {bulkScope ? `Apply to ${targets.length} of ${inView} in view` : 'Apply'}
                </button>
              )}
              {bulkScope && bulkScope !== 'local' && !running && (
                <label style={{ display:'flex', alignItems:'center', gap:5, fontSize:15, color:'var(--t3)', cursor:'pointer' }}>
                  <input type="checkbox" checked={bulkResend} onChange={e=>setBulkResend(e.target.checked)} /> include products already {bulkScope} (re-send to every venue)
                </label>
              )}
              {bulkScope && !running && (
                <span style={{ fontSize:15, color:'var(--t4)' }}>
                  {targets.length === 0
                    ? `All ${inView} in view ${inView === 1 ? 'is' : 'are'} already ${bulkScope}${bulkScope !== 'local' ? ' (check include to re-send them)' : ''}.`
                    : `${already ? `${already} already ${bulkScope}${bulkResend ? ', included' : ', check include to re-send them'}. ` : ''}Variants and sub-items follow their product.`}
                </span>
              )}
            </div>
          );
        })()}

        {/* v5.7.34: bulk TAX PROFILE apply — the profiles sibling of the rate
            fix-up above. Two scopes: fill only the items with no profile, or
            stamp every active item (a US venue pointing its whole menu at one
            combined profile in a click). Writes item.taxProfileId only. */}
        {!showArchived && (() => {
          const profiles = (taxProfiles || []).filter(p => p.active !== false);
          if (!profiles.length) return null;
          const activeItems = menuItems.filter(i => !i.archived);
          const missingProfile = activeItems.filter(i => !i.taxProfileId);
          if (!activeItems.length) return null;
          // 5.12.99: say what covers the rest, with its rate, and name any product whose old style
          // rate sits in front of the profiles (the one way a profile venue undercharges).
          const venueProfile = profiles.find(p => p.id === venueDefaultTaxProfileId) || null;
          const coverWords = venueProfile
            ? `Items with no profile of their own follow their category, then the venue default: ${profileLabel(venueProfile)}.`
            : 'Categories and the venue default cover items with no profile of their own.';
          const stripOnProfiles = venueRunsOnProfiles({ taxProfiles: profiles, taxRates: ownTaxRates, venueDefaultProfileId: venueDefaultTaxProfileId, isMirror: isLegacyMirror });
          const onOldRate = stripOnProfiles ? productsOnOldRate(activeItems, ownTaxRates) : [];
          const oldRateNote = onOldRate.length > 0 && (
            <span style={{ fontSize:15, color:'var(--amber, #F5A623)', flexBasis:'100%' }}>
              {onOldRate.length} product{onOldRate.length === 1 ? ' holds' : 's hold'} an old style rate, which comes before the category and venue profiles: {onOldRate.slice(0, 8).map(i => `${i.menuName || i.name || 'Item'} (${rateLabel(ownTaxRates.find(r => r.id === i.taxRateId))})`).join(', ')}{onOldRate.length > 8 ? ` and ${onOldRate.length - 8} more` : ''}. Open the product, Tax, and set Old style rate to None to follow the profiles.
            </span>
          );
          // 27 Sep 2026: bounded, awaited, only the profile column, compare and set per product,
          // and one honest summary ("set on 428, 3 skipped: changed elsewhere").
          const apply = async (targets, label, onlyMissing) => {
            if (bulkRun) return;   // (a venue reload that is running is waited for, not refused)
            const pName = profiles.find(p => p.id === bulkProfileId)?.name || 'Tax profile';
            setBulkRun({ done:0, total:targets.length });
            const out = await bulkUpdateMenuItems(
              targets.map(i => ({ id: i.id, patch: { taxProfileId: bulkProfileId }, onlyIf: onlyMissing ? (row) => !row.taxProfileId : null })),
              { onProgress: (done, total) => setBulkRun({ done, total }) });
            setBulkRun(null);
            markBOChange();
            showToast(`${bulkSummaryWords(out, pName)} (${label})`, (out.failed||out.skipped||out.gone) ? 'error' : 'success', 9000);
          };
          return (
            <div style={{ padding:'8px 12px', borderBottom:'1px solid var(--bdr)', background:'color-mix(in srgb, var(--acc) 9%, transparent)', display:'flex', alignItems:'center', gap:10, flexWrap:'wrap', flexShrink:0 }}>
              <span style={{ fontSize:15, fontWeight:700, color:'var(--t2)' }}>Tax profile quick apply</span>
              <select value={bulkProfileId} onChange={e=>setBulkProfileId(e.target.value)} style={{ ...inp, width:'auto', fontSize:15, cursor:'pointer' }}>
                <option value="">Pick a profile</option>
                {profiles.map(p=><option key={p.id} value={p.id}>{profileLabel(p)}</option>)}
              </select>
              <button disabled={!bulkProfileId || !missingProfile.length}
                onClick={()=>apply(missingProfile, 'items without a profile', true)}
                style={{ padding:'6px 14px', borderRadius:8, cursor:(bulkProfileId&&missingProfile.length)?'pointer':'not-allowed', fontFamily:'inherit', background:(bulkProfileId&&missingProfile.length)?'var(--acc)':'var(--bg3)', border:'none', color:(bulkProfileId&&missingProfile.length)?'#0b0c10':'var(--t4)', fontSize:15, fontWeight:800 }}>
                Fill {missingProfile.length} without one
              </button>
              <button disabled={!bulkProfileId}
                onClick={()=>{ if (window.confirm(`Set this profile on ALL ${activeItems.length} items? Existing item profiles are replaced. A product's own profile comes before any old style rate on it.`)) apply(activeItems, 'all items', false); }}
                style={{ padding:'6px 14px', borderRadius:8, cursor:bulkProfileId?'pointer':'not-allowed', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr)', color:bulkProfileId?'var(--t1)':'var(--t4)', fontSize:15, fontWeight:800 }}>
                Apply to all {activeItems.length}
              </button>
              <span style={{ fontSize:15, color:'var(--t4)' }}>{coverWords}</span>
              {oldRateNote}
            </div>
          );
        })()}

        {/* Column headers */}
        <div style={{ display:'grid', gridTemplateColumns:COL, gap:0, padding:'7px 12px', borderBottom:'2px solid var(--bdr)', background:'var(--bg2)', flexShrink:0, alignItems:'center' }}>
          <div/>
          <div style={hdrSt}>Item</div>
          <div style={hdrSt} title={activeText('Local: this venue only. Shared: every venue in the [[organisation]], each can override price, category and image. Global: managed centrally, identical everywhere.')}>Sharing</div>
          <div style={hdrSt}>Type</div>
          <div style={{ ...hdrSt, textAlign:'right' }}>Price</div>
          {showMoney && <div style={{ ...hdrSt, textAlign:'right' }}>Cost</div>}
          {showMoney && <div style={{ ...hdrSt, textAlign:'right' }} title={activeTaxWords().us ? 'Gross profit %, worked out from the linked recipe on the price before tax' : 'Gross profit %, auto-calculated from the linked recipe, on the ex-VAT price'}>GP %</div>}
          <div style={{ ...hdrSt, textAlign:'center' }}>Mods</div>
          <div style={{ ...hdrSt, textAlign:'center' }} title="Allergens"><Icon name="warn" size={11} style={{ display:'inline-block' }} /></div>
        </div>

        {/* Scrollable list */}
        <div style={{ flex:1, overflowY:'auto' }}>

          {/* ── Archived items view ── */}
          {showArchived && (
            <>
              {parents.length === 0 ? (
                <div style={{ textAlign:'center', padding:'48px', color:'var(--t4)', fontSize:16 }}>
                  <div style={{ opacity:.12, marginBottom:12, display:'flex', justifyContent:'center' }}><Icon name="package" size={32} /></div>
                  <div style={{ fontWeight:600, color:'var(--t3)' }}>No archived items</div>
                </div>
              ) : parents.map(item => {
                const isSel = selItemId === item.id;
                return (
                  <div key={item.id} onClick={()=>setSelItemId(isSel?null:item.id)}
                    style={{ display:'flex', alignItems:'center', gap:12, padding:'10px 14px', cursor:'pointer',
                      background:isSel?'var(--acc-d)':'transparent', borderBottom:'1px solid var(--bdr)', transition:'background .1s' }}>
                    <div style={{ flex:1, minWidth:0 }}>
                      <div style={{ fontSize:17, fontWeight:600, color:isSel?'var(--acc)':'var(--t3)', textDecoration:'line-through', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                        {item.menuName||item.name}
                      </div>
                      <div style={{ fontSize:15, color:'var(--t4)', marginTop:2 }}>{item.type} · archived</div>
                    </div>
                    <button onClick={e=>{
                      e.stopPropagation();
                      // 15 Dec 2026 (lib/menuRules.js rule 12): an item brought back may not share a
                      // live item's name. Said here, long enough to read (9 seconds), and nothing is
                      // changed. The store checks again against its own list: when it refuses, it
                      // says so itself and "restored" is never shown.
                      const clash = inNameRule({ ...item, archived:false }) ? findDuplicateProductName(menuItems, item.menuName || item.name, item.id) : null;
                      if (clash) { showToast(unarchiveNameWords(item.menuName || item.name, clash), 'error', 9000); return; }
                      Promise.resolve(updateMenuItem(item.id, { archived:false })).then(r => {
                        if (r && r.outcome === 'blocked') return;
                        showToast(`${item.menuName||item.name} restored`, 'success');
                      }).catch(() => {});
                      markBOChange();
                      setSelItemId(null);
                    }} style={{ padding:'5px 12px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--grn-d)', border:'1px solid var(--grn-b)', color:'var(--grn)', fontSize:15, fontWeight:700, flexShrink:0 }}>
                      Unarchive
                    </button>
                  </div>
                );
              })}
            </>
          )}

          {/* ── Sub-items flat list ── */}
          {!showArchived && typeFilter === 'subitem' && (
            <>
              {parents.length === 0 ? (
                <div style={{ textAlign:'center', padding:'48px', color:'var(--t4)', fontSize:16 }}>
                  <div style={{ fontSize:32, opacity:.12, marginBottom:12 }}>⊕</div>
                  <div style={{ fontWeight:600, color:'var(--t3)', marginBottom:6 }}>No sub-items yet</div>
                  <div style={{ fontSize:15, color:'var(--t4)', marginBottom:16, lineHeight:1.6 }}>Sub-items are modifier options, Whole Milk, Oat Milk, Chips etc.<br/>Create an item and set its type to "Sub item".</div>
                </div>
              ) : parents.map(item => {
                const isSel = selItemId === item.id;
                const price = item.pricing?.base ?? item.price ?? 0;
                return (
                  <div key={item.id} onClick={()=>setSelItemId(isSel?null:item.id)}
                    style={{ display:'flex', alignItems:'center', gap:12, padding:'10px 14px', cursor:'pointer',
                      background:isSel?'var(--acc-d)':'transparent', borderBottom:'1px solid var(--bdr)', transition:'background .1s' }}>
                    {/* POS visibility toggle */}
                    <div onClick={e=>{e.stopPropagation();updateMenuItem(item.id,{soldAlone:!item.soldAlone});markBOChange();}}
                      title={item.soldAlone?'Visible on POS, click to hide':'Hidden from POS, click to show'}
                      style={{ width:32, height:18, borderRadius:9, background:item.soldAlone?'var(--grn)':'var(--bg5)', border:`1.5px solid ${item.soldAlone?'var(--grn)':'var(--bdr2)'}`, position:'relative', flexShrink:0, cursor:'pointer', transition:'all .2s' }}>
                      <div style={{ width:13, height:13, borderRadius:'50%', background:'#fff', position:'absolute', top:2, left:item.soldAlone?16:2, transition:'left .2s', boxShadow:'0 1px 3px #0003' }}/>
                    </div>
                    <div style={{ flex:1, minWidth:0 }}>
                      <div style={{ fontSize:17, fontWeight:600, color:isSel?'var(--acc)':'var(--t1)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                        {item.menuName||item.name}
                      </div>
                      <div style={{ fontSize:15, color:item.soldAlone?'var(--grn)':'var(--t4)', marginTop:1 }}>
                        {item.soldAlone ? '✓ Visible on POS' : 'Modifier only, not on POS'}
                      </div>
                    </div>
                    <span style={{ fontSize:15, fontWeight:700, color:'var(--acc)', fontFamily:'var(--font-mono)', flexShrink:0 }}>
                      {price>0?`${money(price)}`:'Free'}
                    </span>
                  </div>
                );
              })}
            </>
          )}

          {typeFilter !== 'subitem' && parents.length === 0 && (
            <div style={{ textAlign:'center', padding:'48px', color:'var(--t4)', fontSize:16 }}>
              <div style={{ opacity:.12, marginBottom:12, display:'flex', justifyContent:'center' }}><Icon name="clipboard" size={36} /></div>
              <div style={{ fontWeight:600, color:'var(--t3)', marginBottom:8 }}>No items found</div>
              <button onClick={addNewItem} style={{ padding:'8px 18px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', background:'var(--acc)', border:'none', color:'#0b0c10', fontSize:17, fontWeight:700 }}>+ Add first item</button>
            </div>
          )}

          {typeFilter !== 'subitem' && parents.map(item => {
            const variants = variantsOf(item.id);
            const hasVars  = variants.length > 0 || (item.type||'simple')==='variants';
            const isSel    = selItemId === item.id;
            const is86     = eightySixIds.includes(item.id);
            const price    = item.pricing?.base ?? item.price ?? 0;
            const fromP    = hasVars && variants.length > 0 ? Math.min(...variants.map(v=>v.pricing?.base??v.price??0)) : price;
            const cat      = allCats.find(c=>c.id===item.cat);
            const color    = cat?.color || 'var(--acc)';
            const modCount = (item.assignedModifierGroups||[]).length + (item.assignedInstructionGroups||[]).length;
            const allergyN = (item.allergens||[]).length;
            // v5.5.813: recipe-derived plate cost + GP% on the ex-VAT net price.
            // 5.12.213: a package's cost is { low, high } (the cheapest and dearest picks); its GP
            // is the range, coloured by the worst case.
            const rawCost  = recipeCosts ? recipeCosts[String(item.id)] ?? null : null;
            const pack     = rawCost != null && typeof rawCost === 'object' && rawCost.pack ? rawCost : null;
            const cost     = pack ? pack.high : rawCost;
            const netPrice = cost != null ? netSell(item) : null;
            const gpOf     = (c) => Math.round(((netPrice - c) / netPrice) * 100);
            const gp       = (cost != null && netPrice != null && netPrice > 0) ? gpOf(cost) : null;
            const gpBest   = pack && gp != null ? gpOf(pack.low) : null;
            // 19 Dec 2026: sizes are folded away until the product's sizes button is pressed (or one
            // of its sizes is the one open in the editor, or a search found a size).
            const varsOpen = hasVars && (openVars.has(item.id) || variants.some(v => v.id === selItemId)
              || (!!search.trim() && variants.some(v => String(v.menuName || v.name || '').toLowerCase().includes(search.trim().toLowerCase()))));
            const toggleVars = (e) => { e.stopPropagation(); setOpenVars(prev => { const n = new Set(prev); if (n.has(item.id)) n.delete(item.id); else n.add(item.id); return n; }); };

            return (
              <div key={item.id}>
                {/* Parent row */}
                <div onClick={()=>setSelItemId(isSel?null:item.id)}
                  onMouseEnter={()=>setHovRow(item.id)} onMouseLeave={()=>setHovRow(null)}
                  style={{ display:'grid', gridTemplateColumns:COL, gap:0, padding:'9px 12px 9px 9px', cursor:'pointer', alignItems:'center',
                    // B3: selection always wins over the out-of-stock treatment.
                    borderLeft:`3px solid ${isSel?'var(--acc)':is86?'var(--red-b)':'transparent'}`,
                    background:isSel?'var(--acc-d)':is86?'var(--red-d)':(hovRow===item.id?'var(--bg2)':'transparent'),
                    borderBottom:item.type==='subitem'&&item.soldAlone?'none':'1px solid var(--bdr)', transition:'background .1s' }}>
                  <div style={{ width:9, height:9, borderRadius:'50%', background:color, flexShrink:0, boxShadow:'inset 0 0 0 1px rgba(0,0,0,.08)' }}/>
                  {/* B6: two-line identity — name, then category glyph + name */}
                  <div style={{ minWidth:0, paddingRight:10 }}>
                    <div style={{ display:'flex', alignItems:'center', gap:7, minWidth:0 }}>
                      <span title={item.menuName||item.name} style={{ fontSize:17, fontWeight:700, color:isSel?'var(--acc)':is86?'var(--red)':'var(--t1)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                        {item.menuName||item.name}
                      </span>
                      {is86 && !isSel && <span style={{ flexShrink:0, fontSize:15, fontWeight:800, padding:'1px 5px', borderRadius:5, background:'var(--red-d)', color:'var(--red)', border:'1px solid var(--red-b)' }}>86'd</span>}
                    </div>
                    {cat ? (
                      <div style={{ display:'flex', alignItems:'center', gap:5, marginTop:2, minWidth:0 }}>
                        <CatGlyph cat={cat} size={14}/>
                        <span style={{ fontSize:15, color:'var(--t4)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{cat.label}</span>
                      </div>
                    ) : item.type === 'subitem' ? (
                      // 19 Dec 2026: the "Also sell standalone" switch is on this line, not a row of its own.
                      <div style={{ display:'flex', alignItems:'center', gap:8, marginTop:2, fontSize:15, color:'var(--t4)', whiteSpace:'nowrap', overflow:'hidden', minWidth:0 }}>
                        <span style={{ overflow:'hidden', textOverflow:'ellipsis', minWidth:0 }}>Modifier option</span>
                        <button type="button" onClick={e=>{ e.stopPropagation(); updateMenuItem(item.id,{soldAlone:!item.soldAlone,cat:item.soldAlone?'':item.cat}); markBOChange(); }}
                          data-sw style={{ display:'inline-flex', alignItems:'center', gap:6, background:'none', border:'none', cursor:'pointer', padding:0, fontFamily:'inherit', flexShrink:0, whiteSpace:'nowrap' }}>
                          <span style={{ width:30, height:17, borderRadius:9, background:'var(--bg5)', border:'1.5px solid var(--bdr2)', position:'relative', flexShrink:0 }}>
                            <span style={{ width:11, height:11, borderRadius:'50%', background:'#fff', position:'absolute', top:2, left:2, boxShadow:'0 1px 3px #0003' }}/>
                          </span>
                          <span style={{ fontSize:15, fontWeight:600, color:'var(--t4)' }}>Also sell standalone</span>
                        </button>
                      </div>
                    ) : (
                      <div style={{ fontSize:15, color:'var(--t4)', marginTop:2, fontStyle:'italic' }}>No category</div>
                    )}
                  </div>
                  {/* v5.9.61: SHARING pill, same colours as the editor's Sharing cards */}
                  <span>
                    {(() => { const sp = SCOPE_PILL[item.scope || 'local'] || SCOPE_PILL.local; return (
                      <span title={item.masterId && item.masterId !== item.id ? 'A copy: managed at the venue that owns it' : sp.label} style={{ display:'inline-flex', alignItems:'center', background:sp.bg, border:`1px solid ${sp.border}`, color:sp.color, borderRadius:6, padding:'2px 8px', fontSize:15, fontWeight:700 }}>
                        {sp.label}{item.masterId && item.masterId !== item.id ? ' ↙' : ''}
                      </span>
                    ); })()}
                  </span>
                  {/* B4: TYPE as a quiet neutral pill. A product with sizes shows a button that opens them. */}
                  <span>
                    {hasVars ? (
                      <button type="button" data-testid="sizes-toggle" aria-expanded={varsOpen} onClick={toggleVars}
                        style={{ display:'inline-flex', alignItems:'center', gap:4, background:varsOpen?'var(--acc-d)':'var(--bg3)', border:`1px solid ${varsOpen?'var(--acc-b)':'var(--bdr)'}`, color:varsOpen?'var(--acc)':'var(--t2)', borderRadius:6, padding:'4px 8px', fontSize:15, fontWeight:700, cursor:'pointer', fontFamily:'inherit', whiteSpace:'nowrap' }}>
                        {variants.length} size{variants.length===1?'':'s'} {varsOpen ? '▴' : '▾'}
                      </button>
                    ) : (
                    <span style={{ display:'inline-flex', alignItems:'center', gap:4, background:'var(--bg3)', border:'1px solid var(--bdr)', color:'var(--t3)', borderRadius:6, padding:'2px 8px', fontSize:15, fontWeight:600 }}>
                      {(item.type||'simple')==='modifiable' && <span style={{ fontSize:15 }}>◈</span>}
                      {typeLabel(item.type||'simple')}
                    </span>
                    )}
                  </span>
                  {/* B1: price is ink, tabular, right-aligned — no category colour */}
                  <span style={{ ...numSt, fontSize:17, fontWeight:700, color:'var(--t1)', textAlign:'right' }}>
                    {hasVars&&variants.length>0 ? `from ${money(fromP)}` : `${money(price)}`}
                  </span>
                  {/* B7: COST + GP% from the linked recipe (read-only, derived) */}
                  {showMoney && (
                    <span style={{ ...numSt, fontSize:15, color:'var(--t3)', textAlign:'right' }}>
                      {recipeCosts == null ? '' : cost != null ? (pack && pack.low !== pack.high ? `${money(pack.low)} to ${money(pack.high)}` : money(cost))
                        : <span title="Cost comes from the linked recipe, add one in Produce → Recipes" style={{ fontSize:15, fontWeight:600, color:'var(--amber, #F5A623)' }}>No recipe</span>}
                    </span>
                  )}
                  {showMoney && (
                    <span style={{ ...numSt, fontSize:17, fontWeight:700, textAlign:'right', color: gp == null ? 'var(--t4)' : gp >= 62 ? 'var(--grn)' : 'var(--amber, #F5A623)' }}>
                      {recipeCosts == null ? '' : gp == null ? '—' : gpBest != null && gpBest !== gp ? `${gp}% to ${gpBest}%` : `${gp}%`}
                    </span>
                  )}
                  {/* B2: MODS as a neutral chip, hidden at zero */}
                  <span style={{ textAlign:'center' }}>
                    {modCount>0 && (
                      <span style={{ display:'inline-flex', alignItems:'center', gap:4, background:'var(--bg3)', border:'1px solid var(--bdr)', color:'var(--t3)', borderRadius:6, padding:'2px 7px', fontSize:15, fontWeight:600 }}>
                        ⊕ {modCount}
                      </span>
                    )}
                  </span>
                  <span style={{ fontSize:15, textAlign:'center', color:allergyN>0?'var(--t3)':'var(--t4)' }}>{allergyN>0?allergyN:''}</span>
                </div>

                {/* soldAlone toggle for sub-items: its own row only once it is sold alone (it then
                    needs a category). Before that the switch is on the item's row. */}
                {item.type==='subitem' && item.soldAlone && (
                  <div onClick={e=>e.stopPropagation()} style={{ padding:'6px 12px 6px 28px', background:item.soldAlone?'#16a34a11':'var(--bg3)', borderBottom:'1px solid var(--bdr)', display:'flex', alignItems:'center', gap:12, flexWrap:'wrap' }}>
                    {/* Sliding toggle */}
                    <button onClick={()=>{ updateMenuItem(item.id,{soldAlone:!item.soldAlone,cat:item.soldAlone?'':item.cat}); markBOChange(); }}
                      style={{ display:'flex', alignItems:'center', gap:8, background:'none', border:'none', cursor:'pointer', padding:0, fontFamily:'inherit' }}>
                      <div style={{ width:36, height:20, borderRadius:10, background:item.soldAlone?'var(--grn)':'var(--bg5)', border:`1.5px solid ${item.soldAlone?'var(--grn)':'var(--bdr2)'}`, position:'relative', transition:'all .2s', flexShrink:0 }}>
                        <div style={{ width:14, height:14, borderRadius:'50%', background:'#fff', position:'absolute', top:2, left:item.soldAlone?18:2, transition:'left .2s', boxShadow:'0 1px 3px #0003' }}/>
                      </div>
                      <span style={{ fontSize:15, fontWeight:700, color:item.soldAlone?'var(--grn)':'var(--t4)' }}>
                        {item.soldAlone?'Sold alone, visible on POS':'Also sell standalone'}
                      </span>
                    </button>
                    {item.soldAlone && (
                      <div style={{ display:'flex', alignItems:'center', gap:6, marginLeft:'auto' }}>
                        <span style={{ fontSize:15, color:'var(--t3)' }}>Category:</span>
                        <select value={item.cat||''} onChange={e=>{updateMenuItem(item.id,{cat:e.target.value}); markBOChange();}}
                          style={{ ...inp, width:'auto', fontSize:15, padding:'3px 8px', color:item.cat?'var(--t1)':'var(--t4)', cursor:'pointer' }}>
                          <option value="">Pick a category</option>
                          {allCats.map(c=><option key={c.id} value={c.id}>{c.label}</option>)}
                        </select>
                        {item.cat && <span style={{ fontSize:15, fontWeight:600, color:'var(--grn)' }}>✓ Will show on POS</span>}
                      </div>
                    )}
                    <SoldAloneNote item={item} style={{ flexBasis:'100%' }} />
                  </div>
                )}
                {/* Variant children: shown once the product's sizes button is pressed */}
                {varsOpen && (
                  <div style={{ background:'var(--bg3)' }}>
                    {variants.map(v => {
                      const vp   = v.pricing||{base:v.price||0};
                      const vSel = selItemId===v.id;
                      const vAll = (v.allergens||[]).length;
                      return (
                        <div key={v.id} onClick={e=>{e.stopPropagation();setSelItemId(vSel?null:v.id);}}
                          style={{ display:'grid', gridTemplateColumns:COL, gap:0, padding:'6px 12px 6px 25px', cursor:'pointer', alignItems:'center',
                            borderLeft:`3px solid ${vSel?'var(--acc)':'transparent'}`,
                            background:vSel?'var(--acc-d)':'transparent', borderBottom:'1px solid var(--bdr)', transition:'background .1s' }}>
                          <div/>
                          <div style={{ display:'flex', alignItems:'center', gap:6, minWidth:0 }}>
                            <span style={{ fontSize:15, color:'var(--t4)', flexShrink:0, lineHeight:1 }}>└</span>
                            <span title={v.menuName||v.name} style={{ fontSize:17, fontWeight:600, color:vSel?'var(--acc)':'var(--t2)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{v.menuName||v.name}</span>
                          </div>
                          <span style={{ fontSize:15, color:'var(--t4)' }} title="A variant follows its product's sharing">↳ follows</span>
                          <span>
                            <span style={{ display:'inline-flex', alignItems:'center', background:'var(--bg3)', border:'1px solid var(--bdr)', color:'var(--t4)', borderRadius:6, padding:'1px 7px', fontSize:15, fontWeight:600 }}>size</span>
                          </span>
                          <span style={{ ...numSt, fontSize:17, fontWeight:700, color:'var(--t1)', textAlign:'right' }}>{money((vp.base||0))}</span>
                          {showMoney && <span/>}
                          {showMoney && <span/>}
                          <span/>
                          <span style={{ fontSize:15, textAlign:'center', color:vAll>0?'var(--t3)':'var(--t4)' }}>{vAll>0?vAll:''}</span>
                        </div>
                      );
                    })}
                    {/* Add size button */}
                    <div style={{ padding:'5px 12px 5px 28px', borderBottom:'1px solid var(--bdr)' }}>
                      <button onClick={e=>{e.stopPropagation();addVariant(item.id,item.cat,item.allergens||[],variants.length);if(item.type!=='variants')updateMenuItem(item.id,{type:'variants'});}}
                        style={{ fontSize:15, fontWeight:600, color, background:'none', border:`1px dashed ${color}55`, borderRadius:6, padding:'2px 10px', cursor:'pointer', fontFamily:'inherit' }}>
                        + Add variant
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      {/* ── Right: item editor ────────────────────────────────────── */}
      {selItem && (
        <ItemEditor
          key={selItem.id}
          item={selItem}
          allCategories={allCats}
          onUpdate={patch=>{ updateMenuItem(selItem.id,patch); markBOChange(); }}
          onArchive={async ()=>{ const id=selItem.id; setSelItemId(null); markBOChange(); if (await archiveMenuItem(id)) showToast('Archived','info'); }}
          onClone={()=>cloneItem(selItem,menuItems,addMenuItem,updateMenuItem,markBOChange,showToast,setSelItemId)}
          onClose={()=>setSelItemId(null)}
          is86={eightySixIds.includes(selItem.id)}
          onToggle86={()=>toggle86(selItem.id)}
          menuItems={menuItems}
          addMenuItem={addMenuItem}
          updateMenuItem={updateMenuItem}
          markBOChange={markBOChange}
          showToast={showToast}
        />
      )}
    </div>
  );
}



// ═══════════════════════════════════════════════════════════════════════════
// ITEM EDITOR
// ═══════════════════════════════════════════════════════════════════════════
// ── Item image upload ─────────────────────────────────────────────────────────
function ItemImageUpload({ item, onUpdate, markBOChange, showToast }) {
  const [uploading, setUploading] = useState(false);
  const [locId, setLocId] = useState(null);

  useEffect(() => {
    getLocationId().then(id => { if (id) setLocId(id); }).catch(() => {});
  }, []);

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) return showToast('Please select an image file', 'error');
    if (file.size > 5 * 1024 * 1024) return showToast('Image must be under 5MB', 'error');

    // Re-resolve locId fresh every time — don't rely on stale state.
    // 'loc-demo' is truthy, so it has to be rejected explicitly or the storage
    // path and the row filter below both get written against a fake location.
    const resolvedLocId = locId || await getLocationId().catch(() => null);
    if (!resolvedLocId || resolvedLocId === 'loc-demo') return showToast('Could not resolve location', 'error');

    setUploading(true);
    const { url, error } = await uploadProductImage(item.id, resolvedLocId, file);
    setUploading(false);

    if (error) {
      console.error('Image upload failed:', error);
      showToast('Upload failed, check connection', 'error');
      return;
    }

    const prevImage = item.image ?? null;
    // 1. Update local store state
    onUpdate({ image: url });

    // 2. Directly write image to Supabase — targeted UPDATE, no full upsert needed
    // This bypasses any store/locationId timing issues
    if (supabase) {
      const { data, error: dbErr } = await supabase
        .from('menu_items')
        .update({ image: url, updated_at: new Date().toISOString() })
        .eq('id', item.id)
        .eq('location_id', resolvedLocId)
        .select('id');
      // Same two traps as archiveVariantRow: `id` alone is cross-tenant, and an
      // update that matched NO rows comes back as a plain success with an empty body.
      const err = dbErr || (!data?.length
        ? new Error('Image update matched 0 rows, RLS blocked it or the row is scoped to another location')
        : null);
      reportSave('item image', err);
      if (err) {
        onUpdate({ image: prevImage });
        showToast('Image was NOT saved: the POS still shows the old one. Check you\'re signed in, then try again', 'error');
        return;
      }
    }

    markBOChange();
    showToast('Image uploaded', 'success');
  };

  const handleRemove = async () => {
    if (!confirm('Remove this image?')) return;
    const resolvedLocId = locId || await getLocationId().catch(() => null);
    if (!resolvedLocId || resolvedLocId === 'loc-demo') return showToast('Could not resolve location', 'error');

    const prevImage = item.image ?? null;
    onUpdate({ image: null });

    // The row is the record — clear it FIRST. Deleting the storage object before a
    // failed/blocked UPDATE would leave every surface pointing at a dead URL.
    if (supabase) {
      const { data, error } = await supabase
        .from('menu_items')
        .update({ image: null, updated_at: new Date().toISOString() })
        .eq('id', item.id)
        .eq('location_id', resolvedLocId)
        .select('id');
      const err = error || (!data?.length
        ? new Error('Image removal matched 0 rows, RLS blocked it or the row is scoped to another location')
        : null);
      reportSave('item image', err);
      if (err) {
        onUpdate({ image: prevImage });
        showToast('Image was NOT removed, it is still live on POS, kiosk and online. Check you\'re signed in, then try again', 'error');
        return;
      }
    }
    // Best-effort: probes four extensions, so most of these 404 by design.
    await deleteProductImage(item.id, resolvedLocId);

    markBOChange();
    showToast('Image removed', 'info');
  };

  return (
    <div>
      <span style={{ fontSize:15, fontWeight:700, color:'var(--t4)', display:'block', marginBottom:6 }}>
        Product image
        <span style={{ fontWeight:400, textTransform:'none', letterSpacing:0, marginLeft:4 }}>(POS, kiosk &amp; online ordering)</span>
      </span>

      {item.image ? (
        <div style={{ position:'relative', borderRadius:12, overflow:'hidden', border:'1px solid var(--bdr)', marginBottom:6 }}>
          <img src={item.image} alt={item.name} style={{ width:'100%', height:140, objectFit:'cover', display:'block' }} />
          <div style={{ position:'absolute', inset:0, background:'linear-gradient(to top, rgba(0,0,0,.6) 0%, transparent 60%)', display:'flex', alignItems:'flex-end', justifyContent:'space-between', padding:'10px 12px' }}>
            <span style={{ fontSize:15, color:'rgba(255,255,255,.8)', fontWeight:600 }}>✓ Image set</span>
            <div style={{ display:'flex', gap:6 }}>
              <label style={{ padding:'5px 10px', borderRadius:7, background:'rgba(255,255,255,.15)', color:'#fff', fontSize:15, fontWeight:600, cursor:'pointer', border:'1px solid rgba(255,255,255,.3)' }}>
                Replace
                <input type="file" accept="image/*" style={{ display:'none' }} onChange={handleFile} />
              </label>
              <button onClick={handleRemove} style={{ padding:'5px 10px', borderRadius:7, background:'rgba(239,68,68,.3)', color:'#fff', fontSize:15, fontWeight:600, cursor:'pointer', border:'1px solid rgba(239,68,68,.5)', fontFamily:'inherit' }}>
                Remove
              </button>
            </div>
          </div>
        </div>
      ) : (
        <label style={{
          display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center',
          gap:6, padding:'20px 16px', borderRadius:12, cursor:'pointer',
          border:'2px dashed var(--bdr2)', background:'var(--bg3)',
          transition:'border-color .15s',
        }}
          onMouseEnter={e=>e.currentTarget.style.borderColor='var(--acc)'}
          onMouseLeave={e=>e.currentTarget.style.borderColor='var(--bdr2)'}
        >
          {uploading ? (
            <span style={{ fontSize:15, color:'var(--t3)' }}>Uploading…</span>
          ) : (
            <>
              <span style={{ display:'flex', color:'var(--t3)' }}><Icon name="image" size={24} /></span>
              <span style={{ fontSize:15, fontWeight:600, color:'var(--t2)' }}>Click to upload image</span>
              <span style={{ fontSize:15, color:'var(--t4)' }}>JPG, PNG or WebP · max 5MB</span>
            </>
          )}
          <input type="file" accept="image/*" style={{ display:'none' }} onChange={handleFile} disabled={uploading} />
        </label>
      )}
    </div>
  );
}

// A sub item with Sold alone ON is a product in its own right. One plain line under the switch
// says so, so a wrong one is easy to spot (Sold alone used to switch itself on for new sub
// items, lib/menuRules.js rule 6). Saved data is never changed for the person.
const SOLD_ALONE_NOTE = 'This shows as its own product on the POS, kiosk and online. Only an option? Turn it off.';
function SoldAloneNote({ item, style }) {
  if (item?.type !== 'subitem' || isOptionOnlyItem(item)) return null;
  return (
    <div data-sold-alone-note style={{ fontSize:15, lineHeight:1.45, fontWeight:600, color:'var(--t2)', background:'var(--acc-d)', border:'1px solid var(--acc-b)', borderRadius:8, padding:'6px 9px', ...style }}>
      {SOLD_ALONE_NOTE}
    </div>
  );
}

function ItemEditor({ item, allCategories, onUpdate, onArchive, onClone, onClose, is86, onToggle86, menuItems, addMenuItem, updateMenuItem, markBOChange, showToast }) {
  const { modifierGroupDefs, instructionGroupDefs, eightySixIds } = useStore();
  // Multi site menu (design 3.2): fields head office owns are read only here (the store refuses
  // them too); a field this site keeps as its own stays editable. null = not managed.
  const msmLock  = itemLock(useMsmLockState(), item.id);
  const openMsm  = useContext(MsmOpenCtx);
  const lockOn   = (col) => !!msmLock && msmLock.locked(col);
  const p        = item.pricing || { base: item.price || 0 };
  const isSub    = item.type === 'subitem';
  const isPizza  = item.type === 'pizza';
  const rootCats = allCategories.filter(c => !c.parentId);
  const subCats  = allCategories.filter(c =>  c.parentId);

  const [secPicked, setSec]       = useState('details');  // always open on Details (was 'flow' for products)
  // 5.12.123: the Steps tab exists only while the product is a Combo. Changing its type away shows
  // Details again (the steps stay saved, and do nothing until it is a Combo again).
  const sec = (secPicked === 'steps' && item.type !== 'combo') ? 'details' : secPicked;
  // 5.12.57: the allergen tick boxes and their heading follow the venue's country (FDA 9 at a US venue).
  const allergenOpts = allergenOptionsFor();
  const allergenWordsNow = foodLawWords();
  const [modSearch, setModSearch] = useState('');
  const [instSearch, setInstSearch] = useState('');
  const [showAllCats, setShowAllCats] = useState(false);  // v5.5.813 — "Also in" chip cap
  const [dragModIdx, setDragModIdx] = useState(null);
  const [overModIdx, setOverModIdx] = useState(null);
  const [dragInstIdx, setDragInstIdx] = useState(null);
  const [overInstIdx, setOverInstIdx] = useState(null);

  const f   = (k,v) => onUpdate({ [k]: v });
  const fp  = (k,v) => onUpdate({ pricing: { ...p, [k]: v===''?null:parseFloat(v)||0 }, ...(k==='base'?{price:parseFloat(v)||0}:{}) });

  // ── Duplicate-name guard (v5.5.797) ────────────────────────────────────────
  // The POS-button-name input is draft-buffered (commit on blur / Enter) so a
  // rename that collides with another live top-level product can be refused
  // with an inline error, without blocking keystrokes mid-typing (e.g. typing
  // "Coke Zero" transiently passes through "Coke"). Variants/sub-items are
  // exempt — sizes legitimately repeat names across parents. Committing also
  // means the v5.5.796 modifier-group rename cascade fires once per rename,
  // not once per keystroke.
  // 15 Dec 2026 (lib/menuRules.js rule 12): sub items are guarded too. Products and sub items
  // share one name space at a site; sizes and spacers are still left out.
  const [nameDraft, setNameDraft] = useState(null);
  useEffect(() => { setNameDraft(null); }, [item.id]);
  const nameGuarded = !item.parentId && (item.type || 'simple') !== 'spacer';
  const nameDup = (nameDraft != null && nameGuarded) ? findDuplicateProductName(menuItems, nameDraft, item.id) : null;
  const commitName = () => {
    if (nameDraft == null) return;
    if (nameGuarded && findDuplicateProductName(menuItems, nameDraft, item.id)) return; // blocked — inline error stays visible
    f('menuName', nameDraft);
    setNameDraft(null);
  };

  // ── Item code (v5.8.100) ───────────────────────────────────────────────────
  // The code we give ezCater for this product. Draft buffered like
  // the name above: committed on blur or Enter, so a duplicate is refused with
  // one plain line instead of a write per keystroke. RENAMING A PRODUCT NEVER
  // TOUCHES THE CODE. It is only ever written from this box.
  const { supported: codesOn, codes: codesById, remember: rememberCode } = useItemCodes();
  // The table first, the item in memory second: a product loaded from an older
  // config snapshot can carry a stale code, and the read is the truth.
  const savedCode = codesById.get(String(item.id)) || codeOf(item) || '';
  const [codeDraft, setCodeDraft] = useState(null);
  const [codeMsg, setCodeMsg] = useState(null);
  useEffect(() => { setCodeDraft(null); setCodeMsg(null); }, [item.id]);

  const applyCode = (raw) => {
    const checked = checkItemCode(raw, { items: menuItems, codesById, itemId: item.id });
    if (checked.error) { setCodeDraft(raw); setCodeMsg(checked.error); return; }
    const next = checked.code || '';
    if (next === savedCode) { setCodeDraft(null); setCodeMsg(null); return; }
    f('itemCode', checked.code);
    rememberCode(item.id, checked.code);
    setCodeDraft(null);
    setCodeMsg(null);
  };

  const commitCode = () => { if (codeDraft != null) applyCode(codeDraft); };

  // Suggest SAVES as well as fills. Pressing it blurs the box, so a suggestion
  // that only filled it would sit there unsaved until the operator clicked back
  // in and out again, which nobody would do.
  const suggestCode = () => {
    const taken = takenItemCodes(menuItems, codesById);
    const picked = suggestItemCode(item.menuName || item.name, taken, item.id);
    if (!picked) { setCodeMsg('Name the product first, then press Suggest.'); return; }
    applyCode(picked);
  };

  // ── Variants ───────────────────────────────────────────────────────────────
  const variants = menuItems.filter(c => c.parentId===item.id && !c.archived)
    .sort(compareMenuItems);
  const isParent = variants.length > 0;

  const addVariant = () => {
    addSizeTo(item, { name:'New variant', menuName:'New variant', receiptName:'New variant', kitchenName:'New variant',
      type:'simple', parentId:item.id, cat:item.cat, allergens:[...item.allergens||[]],
      pricing:{ base:0, dineIn:null, takeaway:null, collection:null, delivery:null, driveThru:null },
      assignedModifierGroups:[], assignedInstructionGroups:[], sortOrder:variants.length }, menuItems, addMenuItem, updateMenuItem);
    if (item.type !== 'variants') onUpdate({ type:'variants' });
    markBOChange();
  };
  const updVariant   = (id, patch) => { updateMenuItem(id, patch); markBOChange(); };
  const removeVariant = async id => {
    const removed = variants.find(v => v.id === id);
    updateMenuItem(id, { archived: true, parentId: null });
    markBOChange();
    const { error } = await archiveVariantRow(id);
    if (error) {
      // Nothing was archived — the variant returns on the next config load and
      // every other till carries on selling it. Put it back rather than lie.
      updateMenuItem(id, { archived: false, parentId: removed?.parentId ?? item.id });
      showToast(`"${removed?.menuName || removed?.name || 'Variant'}" was NOT removed, it is still on sale. Check you're signed in, then try again`, 'error');
      return;
    }
    showToast('Variant removed', 'info');
    if (variants.filter(v => v.id !== id).length === 0) onUpdate({ type: 'simple' });
  };
  const reorderVariants = (from, to) => {
    const arr = [...variants]; const [moved] = arr.splice(from, 1); arr.splice(to, 0, moved);
    arr.forEach((v,i) => { if ((v.sortOrder??999) !== i) updateMenuItem(v.id, { sortOrder:i }); });
    markBOChange();
  };

  // ── Modifier assignment ────────────────────────────────────────────────────
  const assignedMods = item.assignedModifierGroups || [];
  const addMod    = gid => { if (assignedMods.find(ag=>ag.groupId===gid)) return; onUpdate({ assignedModifierGroups:[...assignedMods,{groupId:gid}] }); markBOChange(); setModSearch(''); };
  const removeMod = gid => { onUpdate({ assignedModifierGroups:assignedMods.filter(ag=>ag.groupId!==gid) }); markBOChange(); };
  const updateMod = (gid,patch) => { onUpdate({ assignedModifierGroups:assignedMods.map(ag=>ag.groupId===gid?{...ag,...patch}:ag) }); markBOChange(); };
  const reorderMods = (from, to) => {
    const arr = [...assignedMods]; const [moved] = arr.splice(from,1); arr.splice(to,0,moved);
    onUpdate({ assignedModifierGroups:arr }); markBOChange();
  };

  // ── Instruction assignment ─────────────────────────────────────────────────
  // Shape-tolerant: accepts legacy ['gid', ...] strings OR new [{groupId, min?}] objects.
  // On any write we normalise to the object shape, so old data auto-upgrades next save.
  const assignedInst = (item.assignedInstructionGroups || []).map(e => typeof e === 'string' ? { groupId: e } : e);
  const hasInst     = gid => assignedInst.some(a => a.groupId === gid);
  const addInst    = gid => { if (hasInst(gid)) return; onUpdate({ assignedInstructionGroups:[...assignedInst, { groupId: gid }] }); markBOChange(); setInstSearch(''); };
  const removeInst = gid => { onUpdate({ assignedInstructionGroups:assignedInst.filter(a=>a.groupId!==gid) }); markBOChange(); };
  const updateInst = (gid, patch) => { onUpdate({ assignedInstructionGroups:assignedInst.map(a=>a.groupId===gid?{...a,...patch}:a) }); markBOChange(); };
  const reorderInst = (from, to) => {
    const arr = [...assignedInst]; const [moved] = arr.splice(from,1); arr.splice(to,0,moved);
    onUpdate({ assignedInstructionGroups:arr }); markBOChange();
  };

  // ── v5.5.948: ONE combined flow — instructions sortable AMONG modifier groups ──
  // The Flow tab used to render mods then instructions as two fixed blocks, so a
  // cooking preference could never be dragged above a modifier group. The combined
  // order lives on item.optionGroupOrder (menu_items.option_group_order) and every
  // surface renders through the same lib/optionFlow.js rule. Dragging also rewrites
  // the two per-kind arrays so anything still reading them alone stays consistent.
  const flowEntries = orderOptionFlow(item.optionGroupOrder, assignedMods, assignedInst, (x) => String(x.groupId));
  const reorderFlow = (from, to) => {
    const arr = [...flowEntries]; const [moved] = arr.splice(from, 1); arr.splice(to, 0, moved);
    onUpdate({
      optionGroupOrder: arr.map(e => e.id),
      assignedModifierGroups: arr.filter(e => e.kind === 'mod').map(e => e.g),
      assignedInstructionGroups: arr.filter(e => e.kind === 'inst').map(e => e.g),
    });
    markBOChange();
  };

  // ── Filtered search lists ──────────────────────────────────────────────────
  const filteredMods = (modifierGroupDefs||[]).filter(g =>
    !assignedMods.find(ag=>ag.groupId===g.id) &&
    (modSearch==='' || (g.name||'').toLowerCase().includes(modSearch.toLowerCase()))
  );
  const filteredInst = (instructionGroupDefs||[]).filter(g =>
    !hasInst(g.id) &&
    (instSearch==='' || (g.name||'').toLowerCase().includes(instSearch.toLowerCase()))
  );

  // 5.12.123 (Combo products, lib/combo.js): a product of type Combo has a Steps tab. Once it HAS
  // steps, its own Flow, Sizes and Modifiers tabs are not offered: the Combo's line never reaches
  // the kitchen, so an option on the Combo itself would go nowhere (each product in a step asks its
  // own), and a Combo with steps has one set price. A Combo with no steps keeps every tab, as today.
  const isCombo = item.type === 'combo';
  const hasSteps = comboHasSteps(item);
  const stepCount = comboSteps(item).length;
  const SECS = [
    { id:'details',   label:'Details' },
    isCombo && { id:'steps', label:`Steps${stepCount ? ` (${stepCount})` : ''}` },
    !isSub && !hasSteps && { id:'flow', label:`Flow${isParent?` · variants`:''}${assignedMods.length>0?` · ${assignedMods.length} mods`:''}` },
    !isSub && !hasSteps && { id:'variants',  label:`Variants${isParent?` (${variants.length})`:''}` },
    !isSub && !hasSteps && { id:'modifiers', label:`Modifiers${assignedMods.length>0?` (${assignedMods.length})`:''}` },
    { id:'pricing',   label:'Pricing' },
    { id:'tax',       label:`Tax${item.taxRateId ? ' ✓' : ''}` },
    { id:'allergens', label:`Allergens & dietary${((item.allergens||[]).length + (item.tags||[]).length)>0?` (${(item.allergens||[]).length + (item.tags||[]).length})`:''}` },
    isPizza && { id:'pizza', label:'Pizza' },
  ].filter(Boolean);

  const lbl = { fontSize:15, fontWeight:700, color:'var(--t3)', display:'block', marginBottom:5 };

  return (
    <div style={{ width:500, borderLeft:'1px solid var(--bdr)', display:'flex', flexDirection:'column', overflow:'hidden', background:'var(--bg1)', flexShrink:0 }}>

      {/* ── Header ──────────────────────────────────────────────────────── */}
      <div style={{ padding:'12px 16px 0', borderBottom:'1px solid var(--bdr)', flexShrink:0, background:'var(--bg1)' }}>
        <div style={{ display:'flex', alignItems:'flex-start', gap:8, marginBottom:10 }}>
          <div style={{ flex:1, minWidth:0 }}>
            {/* v5.5.813 (handoff marker 7): out-of-stock is labelled, not just a
                bare red number, so the state is unambiguous at a glance. */}
            <div style={{ display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
              <div style={{ fontSize:19, fontWeight:800, color:'var(--t1)', lineHeight:1.3, minWidth:0, overflow:'hidden', textOverflow:'ellipsis' }}>{item.menuName||item.name}</div>
              {is86 && (
                <span style={{ display:'inline-flex', alignItems:'center', gap:5, background:'var(--red-d)', border:'1px solid var(--red-b)', color:'var(--red)', borderRadius:999, padding:'2px 9px', fontSize:15, fontWeight:800, whiteSpace:'nowrap', flexShrink:0 }}>
                  <span style={{ width:5, height:5, borderRadius:'50%', background:'var(--red)' }}/>86 · Out of stock
                </span>
              )}
            </div>
            <MsmLocked on={lockOn('type')} label="Type">
            <div style={{ display:'flex', gap:5, marginTop:4, flexWrap:'wrap' }}>
              {[['simple','Simple'],['modifiable','Modifiable'],['variants','Has variants'],['combo','Combo'],['subitem','Sub item']].map(([v,l]) => {
                const act = (item.type||'simple')===v || (v==='variants'&&isParent&&item.type!=='pizza');
                return <button key={v} onClick={()=>f('type',v)} style={{ padding:'2px 7px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:act?700:400, border:`1px solid ${act?'var(--acc)':'var(--bdr)'}`, background:act?'var(--acc-d)':'var(--bg3)', color:act?'var(--acc)':'var(--t4)' }}>{l}</button>;
              })}
            </div>
            </MsmLocked>
          </div>
          <div style={{ display:'flex', gap:5, flexShrink:0 }}>
            <button onClick={onToggle86} style={{ fontSize:15, padding:'3px 8px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', border:`1px solid ${is86?'var(--grn-b)':'var(--red-b)'}`, background:is86?'var(--grn-d)':'var(--red-d)', color:is86?'var(--grn)':'var(--red)', fontWeight:700 }}>{is86?'Un-86':'86'}</button>
            <button onClick={onClose} style={{ background:'none', border:'none', color:'var(--t4)', cursor:'pointer', fontSize:18, lineHeight:1 }}>×</button>
          </div>
        </div>
        {/* v5.5.813 (handoff marker 8): the tab strip still scrolls, but the
            scrollbar is hidden and a right edge-fade hints at more tabs. */}
        <style>{`.mm-tabs::-webkit-scrollbar{display:none}`}</style>
        <div style={{ position:'relative' }}>
        <div className="mm-tabs" style={{ display:'flex', gap:0, marginBottom:'-1px', overflowX:'auto', scrollbarWidth:'none', paddingRight:30 }}>
          {SECS.map(s => (
            <button key={s.id} onClick={()=>setSec(s.id)} style={{ padding:'8px 12px', cursor:'pointer', fontFamily:'inherit', border:'none', borderBottom:`2px solid ${sec===s.id?'var(--acc)':'transparent'}`, background:'transparent', color:sec===s.id?'var(--acc)':'var(--t4)', fontSize:15, fontWeight:sec===s.id?700:400, whiteSpace:'nowrap', flexShrink:0, transition:'color .12s' }}>{s.label}</button>
          ))}
        </div>
        <div style={{ position:'absolute', right:0, top:0, bottom:1, width:38, pointerEvents:'none',
          background:'linear-gradient(90deg, transparent, var(--bg1) 72%)' }}/>
        </div>
      </div>

      {/* ── Content ─────────────────────────────────────────────────────── */}
      <div style={{ flex:1, overflowY:'auto', padding:'16px' }}>
        {msmLock && <MsmLockBanner kind="product" kept={msmLock.kept} onOpen={openMsm} />}

        {/* ════ DETAILS ════════════════════════════════════════════════════ */}
        {sec==='details' && (
          <div style={{ display:'flex', flexDirection:'column', gap:14 }}>

            {/* Peter, 23 Sep 2026: the base price lives HERE, beside the name, because
                it is the first thing anyone setting up a product reaches for. The
                Pricing tab keeps the channel prices and the per-menu tiers, which are
                exceptions to this number. Same field (pricing.base, via fp), so there
                is one source of truth and nothing to keep in step. */}
            <div style={{ display:'grid', gridTemplateColumns: isParent ? '1fr' : '1fr 150px', gap:10 }}>
              <MsmLocked on={lockOn('menu_name')} label="Name">
              <div>
                <span style={lbl}>POS button name</span>
                <input style={{ ...inp, ...(nameDup ? { border:'1.5px solid var(--red-b)' } : {}) }}
                  value={nameDraft ?? (item.menuName||'')}
                  onChange={e=>setNameDraft(e.target.value)}
                  onBlur={commitName}
                  onKeyDown={e=>{ if (e.key==='Enter') e.currentTarget.blur(); }}
                  placeholder="Name shown on POS button"/>
                {nameDup && (
                  <div style={{ fontSize:15, color:'var(--red)', marginTop:4, fontWeight:600 }}>
                    {nameTakenWords(nameDraft, nameDup)}
                  </div>
                )}
              </div>
              </MsmLocked>
              {!isParent && (
                <div>
                  <span style={lbl}>Base price</span>
                  <MsmLocked on={lockOn('pricing')} label="Price">
                  <div style={{ position:'relative' }}>
                    <span style={{ position:'absolute', left:10, top:'50%', transform:'translateY(-50%)', fontSize:16, color:'var(--acc)', fontWeight:700 }}>{currencySymbol()}</span>
                    {/* Shows EMPTY once cleared, same rule as the Pricing tab used to have:
                        forcing a 0 back in put the next digit beside it (05). */}
                    <input type="number" step="0.01" min="0" {...selectOnFocus} aria-label="Base price"
                      style={{ ...inp, paddingLeft:26, fontSize:16, fontWeight:800, color:'var(--acc)' }}
                      value={(p.base||p.base===0)?p.base:''} placeholder="0.00"
                      onChange={e=>fp('base',e.target.value)}/>
                  </div>
                  </MsmLocked>
                </div>
              )}
            </div>
            {isParent && (
              <div style={{ padding:'8px 10px', background:'var(--bg3)', borderRadius:8, fontSize:15, color:'var(--t3)', marginTop:-6 }}>
                This item has variants. Each variant carries its own price, set in the Variants tab.
              </div>
            )}

            {!isSub && (
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10 }}>
                {/* Locked per field: a site that keeps one of them as its own can still edit it (design 3.2). */}
                <MsmLocked on={lockOn('receipt_name')} label="Receipt name">
                <div><span style={lbl}>Receipt name</span><input style={inp} value={item.receiptName||''} onChange={e=>f('receiptName',e.target.value)} placeholder="Same as above"/></div>
                </MsmLocked>
                <MsmLocked on={lockOn('kitchen_name')} label="Kitchen name">
                <div><span style={lbl}>Kitchen / KDS</span><input style={inp} value={item.kitchenName||''} onChange={e=>f('kitchenName',e.target.value)} placeholder="Same as above"/></div>
                </MsmLocked>
              </div>
            )}

            {/* v5.8.100: Item code. Hidden entirely until the column exists. */}
            {codesOn && (
              <MsmLocked on={lockOn('item_code')} label="Item code">
              <div>
                <span style={lbl}>Item code</span>
                <div style={{ display:'flex', gap:8, alignItems:'center' }}>
                  <input
                    style={{ ...inp, flex:1, letterSpacing:'.06em', fontWeight:700,
                      ...(codeMsg ? { border:'1.5px solid var(--red-b)' } : {}) }}
                    value={codeDraft ?? savedCode}
                    maxLength={ITEM_CODE_MAX}
                    onChange={e=>{ setCodeDraft(e.target.value.toUpperCase()); setCodeMsg(null); }}
                    onBlur={commitCode}
                    onKeyDown={e=>{ if (e.key==='Enter') e.currentTarget.blur(); }}
                    placeholder="e.g. FLATWHITE"
                    aria-label="Item code"/>
                  <button onClick={suggestCode}
                    style={{ padding:'8px 12px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:700,
                      border:'1px solid var(--bdr2)', background:'var(--bg3)', color:'var(--t1)', flexShrink:0 }}>
                    Suggest
                  </button>
                </div>
                <div style={{ fontSize:15, color:'var(--t4)', marginTop:4, lineHeight:1.4 }}>{ITEM_CODE_HELP}</div>
                {codeMsg && (
                  <div style={{ fontSize:15, color:'var(--red)', marginTop:4, fontWeight:600 }}>{codeMsg}</div>
                )}
              </div>
              </MsmLocked>
            )}

            {/* v5.5.28: description is editable for sub-items too. The text shows on the
                kiosk modifier picker when the option matches this sub-item by name. */}
            <MsmLocked on={lockOn('description')} label="Description">
            <div>
              <span style={lbl}>Description <span style={{ fontWeight:400, textTransform:'none', letterSpacing:0 }}>{isSub ? '(shown in modifier picker on kiosk)' : '(kiosk & online)'}</span></span>
              <textarea style={{ ...inp, resize:'none', height:56 }} value={item.description||''} onChange={e=>f('description',e.target.value)} placeholder={isSub ? 'Brief description shown when this sub-item appears in a modifier group…' : 'Brief description shown to customers…'}/>
            </div>
            </MsmLocked>

            <MsmLocked on={lockOn('image')} label="Photo">
            <ItemImageUpload item={item} onUpdate={onUpdate} markBOChange={markBOChange} showToast={showToast} />
            </MsmLocked>

            <MsmLocked on={lockOn('cat')} label="Category">
            <div>
              <span style={lbl}>Primary category</span>
              <select value={item.cat||''} onChange={e=>f('cat',e.target.value)} style={{ ...inp, cursor:'pointer' }}>
                <option value="">None</option>
                {rootCats.map(c=><optgroup key={c.id} label={c.label}><option value={c.id}>{c.label}</option>{subCats.filter(s=>s.parentId===c.id).map(s=><option key={s.id} value={s.id}>  └ {s.label}</option>)}</optgroup>)}
              </select>
            </div>
            </MsmLocked>

            {/* v5.5.813 (handoff marker 9): with 26 categories this list ran ~6 rows
                and pushed Sharing + Lock pricing below the fold. Capped at 9 with a
                "+ N more" toggle. Unlike the mock these chips are TOGGLES, not a
                read-only list, so selected chips always sort first and stay
                visible, and the toggle only hides unselected ones. Nothing becomes
                unreachable. */}
            {(() => {
              const chipCats = [...rootCats, ...subCats].filter(c => c.id !== item.cat);
              const isOn = c => (item.cats || []).includes(c.id);
              const ordered = [...chipCats.filter(isOn), ...chipCats.filter(c => !isOn(c))];
              const shown = showAllCats ? ordered : ordered.slice(0, 9);
              const hidden = ordered.length - shown.length;
              return (
                <MsmLocked on={lockOn('cats')} label="Extra categories">
                <div>
                  <span style={lbl}>Also in</span>
                  <div style={{ display:'flex', flexWrap:'wrap', gap:4 }}>
                    {shown.map(c=>{
                      const on = isOn(c);
                      return <button key={c.id} onClick={()=>{const cur=item.cats||[];onUpdate({cats:on?cur.filter(id=>id!==c.id):[...cur,c.id]});}} style={{ padding:'2px 7px', borderRadius:10, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:on?700:400, border:`1px solid ${on?'var(--acc)':'var(--bdr)'}`, background:on?'var(--acc-d)':'var(--bg3)', color:on?'var(--acc)':'var(--t4)', display:'inline-flex', alignItems:'center', gap:3 }}>{c.icon && <EmojiIcon value={c.icon} fallback="utensils" size={11} />}{c.label}</button>;
                    })}
                    {(hidden > 0 || showAllCats) && (
                      <button onClick={()=>setShowAllCats(v=>!v)} style={{ padding:'2px 9px', borderRadius:10, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:700, border:'1px dashed var(--bdr2)', background:'transparent', color:'var(--acc)' }}>
                        {showAllCats ? 'Show fewer' : `+ ${hidden} more`}
                      </button>
                    )}
                  </div>
                </div>
                </MsmLocked>
              );
            })()}

            {/* v4.6.2b: visibility (POS/Kiosk/Online/Delivery) UI removed — surface targeting will move to per-menu assignment in v4.6.3+. Existing visibility data preserved on items. */}
            {/* 5.12.115 "Sold as" (lib/soldAs.js; Peter, 26 Nov 2026: "we also need to be able to say if a
                product can be sold as that order type", wine is dine in only). Ticked = sold on that
                order type. A variant follows its product, so a variant has no boxes of its own. Head office
                sets it for a product the Multi site menu manages. */}
            {!item.parentId && !isOptionOnlyItem(item) && (() => {
              const no = notSoldAs(item);
              const mates = (menuItems || []).filter(i => i && i.id !== item.id && !i.archived && !i.parentId && item.cat && i.cat === item.cat && !isOptionOnlyItem(i));
              const differ = mates.filter(i => !sameSoldAs(i, item));
              const catLabel = allCategories.find(c => c.id === item.cat)?.label || 'this category';
              return (
                <MsmLocked on={!!msmLock} label="Sold as">
                <div data-testid="mm-sold-as">
                  <span style={lbl}>Sold as <span style={{ fontWeight:400, textTransform:'none', letterSpacing:0 }}>(uncheck an order type this is not sold on)</span></span>
                  <div style={{ display:'flex', flexWrap:'wrap', gap:6 }}>
                    {SOLD_AS_TYPES.map(k => {
                      const on = !no.includes(k);
                      return (
                        <button key={k} type="button" aria-pressed={on} onClick={() => f('visibility', toggleSoldAs(item.visibility, k, !on))}
                          style={{ padding:'5px 10px', borderRadius:20, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:650,
                            border:`1px solid ${on ? 'var(--acc)' : 'var(--bdr2)'}`, background: on ? 'var(--acc-d)' : 'transparent', color: on ? 'var(--acc)' : 'var(--t4)', textDecoration: on ? 'none' : 'line-through' }}>
                          {on ? '✓ ' : ''}{activeWord(SOLD_AS_WORDS[k])}
                        </button>
                      );
                    })}
                  </div>
                  <div style={{ fontSize:15, color:'var(--t4)', marginTop:5, lineHeight:1.45 }}>
                    {no.length ? `${soldAsSummary(item, activeWord)}. On the POS it is greyed out on the other order types, and it is left off the kiosk and online for them.` : 'Sold on every order type.'}
                    {differ.length > 0 && !msmLock && (
                      <> <button type="button" data-testid="mm-sold-as-category" onClick={() => {
                        differ.forEach(i => updateMenuItem(i.id, { visibility: withNotSoldAs(i.visibility, no) }));
                        markBOChange?.();
                        showToast?.(`${differ.length} more product${differ.length === 1 ? '' : 's'} in ${catLabel} now ${no.length ? `set to ${soldAsSummary(item, activeWord).toLowerCase()}` : 'sold on every order type'}`, 'success');
                      }} style={{ background:'none', border:'none', padding:0, color:'var(--acc)', fontWeight:700, cursor:'pointer', fontFamily:'inherit', fontSize:15 }}>
                        Use this for all {mates.length} other product{mates.length === 1 ? '' : 's'} in {catLabel}
                      </button></>
                    )}
                  </div>
                </div>
                </MsmLocked>
              );
            })()}

            {/* v4.6.3: Sharing & ownership scope. Only shown on top-level items (variants inherit). */}
            {/* v5.5.877 (Bug 1b): also hide on variant children (parentId set) — scope is a
                product-level property; sharing a child directly used to create a standalone
                product at peer locations. setMenuItemScope now redirects a child to its parent,
                but hiding the control keeps the operator on the correct (parent) row. */}
            {!item.parentId && (!isSub || !isOptionOnlyItem(item)) && (   /* v5.9.75: a sold-alone sub item is a product, so it shares */
              <div>
                <span style={lbl}>Sharing</span>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginTop: 4 }}>
                  {[
                    { id: 'local',  label: 'Local',  desc: 'This location only.' },
                    { id: 'shared', label: 'Shared', desc: 'All locations in this org. Each can override price, category, image.' },
                    { id: 'global', label: 'Global', desc: 'Managed centrally. Edit once, applies everywhere. No overrides.' },
                  ].map(s => {
                    const on = (item.scope || 'local') === s.id;
                    return (
                      <button key={s.id} onClick={async () => {
                      // v4.7.0: setMenuItemScope handles the full promote/demote flow:
                      // - local→shared/global creates copies at peer locations
                      // - shared↔global rescopes all sibling rows
                      // - shared/global→local just clears flags on this row
                      const prev = item.scope || 'local';
                      // 5.12.123: a Combo with steps stays at this site for now (db.js setMenuItemScope
                      // refuses it too): say so before anything is written.
                      if (s.id !== 'local' && comboHasSteps(item)) { showToast(COMBO_WORDS.share, 'error'); return; }
                      // Optimistic UI update first
                      onUpdate({ scope: s.id });
                      try {
                        const result = await setMenuItemScope(item, s.id);
                        reportSave('item scope', result.ok ? null : (result.error || new Error('Scope change failed')));
                        if (!result.ok) {
                          showToast(`Couldn't change scope: ${result.error?.message || result.error || 'unknown'}`, 'error');
                          onUpdate({ scope: prev }); // revert
                          return;
                        }
                        const notReached = result.skippedPeers ? `, NOT reached at ${result.skippedPeers} venue(s), try again` : '';
                        if (result.action === 'promoted')   showToast(`"${item.name}" promoted to ${s.id}, copied to ${result.createdCount} other location(s)${notReached}`, result.skippedPeers ? 'error' : 'success');
                        else if (result.action === 'demoted')  showToast(`"${item.name}" set to local at this site only, siblings unchanged`, 'info');
                        else if (result.action === 'rescoped') showToast(`"${item.name}" rescoped to ${s.id} across ${result.updatedSiblings + 1} location(s)${notReached}`, result.skippedPeers ? 'error' : 'success');
                        if (Array.isArray(result.unmapped) && result.unmapped.length) {
                          // Words, not uuids: "Location 2: tax rate 'VAT 20%'".
                          showToast(`No equivalent at ${result.unmapped.slice(0, 4).map((u) => u.replace('|', ': ')).join('; ')}${result.unmapped.length > 4 ? '…' : ''}`, 'info');
                        }
                        // One name, one item at a site (lib/menuRules.js shareCopyNameCheck): a copy a taken name stopped.
                        if (Array.isArray(result.nameTaken) && result.nameTaken.length) showToast(shareNameTakenSummary(result.nameTaken), 'warning', 9000);
                        markBOChange();
                      } catch (e) {
                        reportSave('item scope', e);
                        console.warn('[MenuManager] scope change failed:', e?.message || e);
                        showToast('Scope change failed: ' + (e?.message || 'unknown error'), 'error');
                        onUpdate({ scope: prev });
                      }
                    }} style={{
                        // v5.5.813 (handoff marker 10): equal cards with an explicit
                        // radio affordance. Selected keeps the existing amber accent —
                        // mapped to the theme's --amber so it holds up in dark + light.
                        background: on ? 'color-mix(in srgb, var(--amber, #F5A623) 11%, transparent)' : 'var(--bg2)',
                        border: '1.5px solid ' + (on ? 'color-mix(in srgb, var(--amber, #F5A623) 45%, transparent)' : 'var(--bdr)'),
                        borderRadius: 10, padding: 10, cursor: 'pointer', textAlign: 'left',
                        color: 'inherit', fontFamily: 'inherit', transition: 'background .12s, border-color .12s',
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                          <span style={{
                            width: 14, height: 14, borderRadius: '50%', flexShrink: 0, display: 'grid', placeItems: 'center',
                            border: `1.5px solid ${on ? 'var(--amber, #F5A623)' : 'var(--bdr2)'}`,
                          }}>
                            {on && <span style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--amber, #F5A623)' }}/>}
                          </span>
                          <span style={{ fontWeight: 700, fontSize:17, color: on ? 'var(--amber, #F5A623)' : 'var(--t1)' }}>{s.label}</span>
                        </div>
                        <div style={{ fontSize:15, color: 'var(--t3)', lineHeight: 1.45, marginTop: 5 }}>{s.desc}</div>
                      </button>
                    );
                  })}
                </div>

                {(item.scope || 'local') !== 'local' && (
                  <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', background: 'var(--bg2)', border: '1px solid var(--bdr)', borderRadius: 6 }}>
                    <button onClick={() => onUpdate({ lockPricing: !item.lockPricing })} style={{
                      width: 32, height: 18, padding: 0, borderRadius: 9, flexShrink: 0,
                      background: item.lockPricing ? 'var(--acc)' : 'var(--bg3)',
                      border: 0, cursor: 'pointer', position: 'relative',
                    }}>
                      <span style={{
                        position: 'absolute', top: 2, left: item.lockPricing ? 16 : 2,
                        width: 14, height: 14, borderRadius: '50%',
                        background: item.lockPricing ? '#fff' : 'var(--t3)', transition: 'all .15s',
                      }} />
                    </button>
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                      <span style={{ fontSize:16, fontWeight: 500, color: 'var(--t1)' }}>Lock pricing</span>
                      <span style={{ fontSize:15, color: 'var(--t3)' }}>Other locations can change category &amp; image but not price.</span>
                    </div>
                  </div>
                )}
              </div>
            )}

            {isSub && (
              <div style={{ display:'flex', flexDirection:'column', gap:10 }}>
                <div style={{ padding:'8px 10px', background:'var(--bg3)', borderRadius:8, fontSize:15, color:'var(--t3)', lineHeight:1.5 }}>
                  Sub items are modifier options, e.g. Whole Milk, Oat Milk, Chips. Assign them to modifier groups in the Modifier groups tab.
                </div>
                {/* Sold alone: the same switch as the Items list, shown here too because this is
                    where the "Sub item" chip is tapped. */}
                <MsmLocked on={lockOn('sold_alone')} label="Sold alone">
                <div>
                  <span style={lbl}>Sold alone</span>
                  <button onClick={()=>f('soldAlone', !item.soldAlone)} aria-pressed={!!item.soldAlone}
                    style={{ display:'flex', alignItems:'center', gap:8, background:'none', border:'none', cursor:'pointer', padding:0, fontFamily:'inherit' }}>
                    <div style={{ width:36, height:20, borderRadius:10, background:item.soldAlone?'var(--grn)':'var(--bg5)', border:`1.5px solid ${item.soldAlone?'var(--grn)':'var(--bdr2)'}`, position:'relative', transition:'all .2s', flexShrink:0 }}>
                      <div style={{ width:14, height:14, borderRadius:'50%', background:'#fff', position:'absolute', top:2, left:item.soldAlone?18:2, transition:'left .2s', boxShadow:'0 1px 3px #0003' }}/>
                    </div>
                    <span style={{ fontSize:15, fontWeight:700, color:item.soldAlone?'var(--grn)':'var(--t3)' }}>{item.soldAlone ? 'On' : 'Off'}</span>
                  </button>
                  <SoldAloneNote item={item} style={{ marginTop:6 }} />
                  {!item.soldAlone && (
                    <div style={{ fontSize:15, color:'var(--t4)', marginTop:4 }}>Only an option. It is not a product on the POS, kiosk or online.</div>
                  )}
                </div>
                </MsmLocked>
                <div>
                  <span style={lbl}>Group tag</span>
                  <input style={inp} value={item.subGroup||''} onChange={e=>f('subGroup',e.target.value)} placeholder="e.g. Milks, Sauces, Proteins…"/>
                  <div style={{ fontSize:15, color:'var(--t4)', marginTop:4 }}>Groups sub-items in the Items → Sub items view. Not shown on POS.</div>
                </div>
              </div>
            )}

          </div>
        )}

        {/* ════ STEPS — a Combo's steps (5.12.123, its own file: ComboStepsTab.jsx) ════ */}
        {sec==='steps' && isCombo && (
          // 5.12.124: a Combo the Multi site menu manages: its steps are head office's (read only here,
          // with the usual lock) unless this site keeps its own steps (msmLock.js, 'combo').
          <MsmLocked on={lockOn('combo')} label="Steps">
            <ComboStepsTab
              item={item}
              menuItems={menuItems}
              categories={allCategories}
              onUpdate={onUpdate}
              markBOChange={markBOChange}
              readOnly={lockOn('combo')}
              keptSteps={!!msmLock && msmLock.kept.has('combo')}
              // Before 20261215a has run no row carries the column, and nothing can be saved to it.
              columnReady={isMock || (menuItems || []).some(i => i && 'combo' in i)}
              eightySixIds={eightySixIds || []}
            />
          </MsmLocked>
        )}

        {/* ════ FLOW — complete customer journey in order ══════════════════ */}
        {sec==='flow' && !isSub && !hasSteps && (
          <div style={{ display:'flex', flexDirection:'column', gap:0 }}>

            {/* Intro */}
            <div style={{ padding:'8px 12px', background:'var(--bg3)', borderRadius:10, marginBottom:14, fontSize:15, color:'var(--t3)', lineHeight:1.5 }}>
              This is the <strong style={{ color:'var(--t1)' }}>exact order</strong> the customer goes through when ordering this item on the POS. Drag modifier groups to reorder them.
            </div>

            {/* STEP 1: Sizes — if item has variants */}
            {(isParent || (item.type||'simple')==='variants') && (
              <div style={{ marginBottom:16 }}>
                <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10 }}>
                  <div style={{ minWidth:30, minHeight:30, borderRadius:'50%', background:'var(--acc)', display:'flex', alignItems:'center', justifyContent:'center', fontSize:15, fontWeight:800, color:'#0b0c10', flexShrink:0 }}>1</div>
                  <span style={{ fontSize:15, fontWeight:700, color:'var(--t1)' }}>Choose {item.variantLabel||'Size'}</span>
                  <span style={{ fontSize:15, color:'var(--t4)' }}>customer picks one</span>
                </div>
                <div style={{ paddingLeft:30 }}>
                  {variants.length === 0 && (
                    <div style={{ padding:'10px', background:'var(--bg3)', borderRadius:8, fontSize:15, color:'var(--t4)', marginBottom:8 }}>No variants yet, click the "Variants" tab to add them</div>
                  )}
                  {variants.map((v,vi) => {
                    const vp = v.pricing || { base: v.price || 0 };
                    return (
                      <div key={v.id} style={{ display:'grid', gridTemplateColumns:'1fr 90px 32px', gap:6, marginBottom:6, alignItems:'center' }}>
                        <input style={{ ...inp, fontSize:17, fontWeight:600 }} value={v.menuName||v.name||''} onChange={e=>updVariant(v.id,{menuName:e.target.value,name:e.target.value,receiptName:e.target.value,kitchenName:e.target.value})} placeholder={`Size ${vi+1}`}/>
                        <div style={{ position:'relative' }}>
                          <span style={{ position:'absolute', left:8, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', fontWeight:700 }}>{currencySymbol()}</span>
                          <input type="number" step="0.01" min="0" {...selectOnFocus} style={{ ...inp, paddingLeft:20, fontSize:17, fontWeight:700, color:'var(--acc)' }} value={vp.base!==undefined?vp.base:''} placeholder="0.00" onChange={e=>updVariant(v.id,{pricing:{...vp,base:parseFloat(e.target.value)||0},price:parseFloat(e.target.value)||0})}/>
                        </div>
                        <button onClick={()=>removeVariant(v.id)} style={{ width:32,height:34,borderRadius:7,border:'1px solid var(--red-b)',background:'var(--red-d)',color:'var(--red)',cursor:'pointer',fontSize:15,display:'flex',alignItems:'center',justifyContent:'center' }}>×</button>
                      </div>
                    );
                  })}
                  <button onClick={addVariant} style={{ padding:'7px 12px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1.5px dashed var(--bdr2)', color:'var(--t3)', fontSize:15, fontWeight:600, marginTop:2 }}>+ Add {item.variantLabel||'variant'}</button>
                </div>
              </div>
            )}

            {/* v5.8.70: options saved on the main product of an item with sizes (from before it had
                sizes, or the old Add to flow box). A size with none of its own still shows them, so
                they are listed below; Move puts them on the sizes (lib/menuRules.js rule 5). */}
            {isParent && (assignedMods.length > 0 || assignedInst.length > 0) && (
              <div style={{ padding:'12px 14px', marginBottom:14, background:'var(--acc-d)', border:'1.5px solid var(--acc-b)', borderRadius:10 }}>
                <div style={{ fontSize:15, fontWeight:700, color:'var(--acc)', marginBottom:4 }}>These options are saved on the main product</div>
                <div style={{ fontSize:15, color:'var(--t2)', lineHeight:1.5, marginBottom:8 }}>
                  An item with variants keeps its options on each variant. Move them so every variant without its own gets a copy. What the POS, kiosk and online show stays the same.
                </div>
                <button onClick={()=>{
                  const move = moveMainProductOptions(item, variants);
                  if (!move) return;
                  for (const { id, patch } of move.sizePatches) updateMenuItem(id, patch);
                  onUpdate(move.mainPatch);
                  markBOChange();
                  showToast?.('Options moved onto the variants', 'success');
                }} style={{ padding:'6px 12px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--acc)', border:'none', color:'#0b0c10', fontSize:15, fontWeight:700 }}>Move options onto the variants</button>
              </div>
            )}

            {/* STEPS — v5.5.948: ONE combined list. Cooking preferences sit AMONG the
                modifier groups and drag anywhere; the order saves to optionGroupOrder
                and every surface (POS/kiosk/online/MPOS) renders it identically. */}
            {flowEntries.map((entry, i) => {
              const stepNum = isParent ? i+2 : i+1;
              if (entry.kind === 'mod') {
                const ag = entry.g;
                const def = (modifierGroupDefs||[]).find(g => g.id === ag.groupId);
                if (!def) return null;
                const isReq = (def.min||0) > 0; // read from group def — single source of truth
                const modeLabel = def.selectionType==='quantity' ? `qty, up to ${def.max||'∞'}` : isSeveral(def) ? `up to ${def.max||'∞'}${isOnceEach(def) ? ', once each' : ''}` : 'pick 1';
                return (
                  <div key={ag.groupId} draggable
                    onDragStart={e=>{setDragModIdx(i);beginDrag(e,i);}} onDragOver={e=>dragOver(e,i,overModIdx,setOverModIdx)}
                    onDrop={e=>{e.preventDefault();if(dragModIdx!==null&&dragModIdx!==i)reorderFlow(dragModIdx,i);setDragModIdx(null);setOverModIdx(null);}}
                    onDragEnd={()=>{setDragModIdx(null);setOverModIdx(null);}}
                    style={{ marginBottom:14, opacity:dragModIdx===i?.4:1, border:`1.5px solid ${overModIdx===i?'var(--acc)':'transparent'}`, borderRadius:10, padding:overModIdx===i?'4px':0, transition:'all .1s' }}>
                    <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:8 }}>
                      <div style={{ minWidth:30, minHeight:30, borderRadius:'50%', background:isReq?'var(--red)':'var(--bg4)', display:'flex', alignItems:'center', justifyContent:'center', fontSize:15, fontWeight:800, color:isReq?'#fff':'var(--t3)', flexShrink:0 }}>{stepNum}</div>
                      <div style={{ flex:1, minWidth:0 }}>
                        <span style={{ fontSize:15, fontWeight:700, color:'var(--t1)' }}>{def.name}</span>
                        <span style={{ fontSize:15, color:'var(--t4)', marginLeft:6 }}>{isReq?'required':'optional'} · {modeLabel}</span>
                      </div>
                      <span style={{ fontSize:15, color:'var(--t4)', cursor:'grab' }}>⠿</span>
                      <button onClick={()=>removeMod(ag.groupId)} style={{ minWidth:30,minHeight:30,borderRadius:6,border:'1px solid var(--red-b)',background:'var(--red-d)',color:'var(--red)',cursor:'pointer',fontSize:15,display:'flex',alignItems:'center',justifyContent:'center' }}>×</button>
                    </div>
                    <div style={{ paddingLeft:30 }}>
                      {(def.options||[]).map(opt => (
                        <span key={opt.id} style={{ display:'inline-block', marginRight:6, marginBottom:4, padding:'3px 9px', borderRadius:12, fontSize:15, background:'var(--bg3)', border:'1px solid var(--bdr)', color:'var(--t2)' }}>
                          {opt.name}{opt.price>0&&<span style={{ color:'var(--t4)', marginLeft:3 }}>+{money(opt.price)}</span>}
                          {opt.subGroupId && <span style={{ color:'var(--acc)', marginLeft:3, fontSize:15 }}>↳</span>}
                        </span>
                      ))}
                      {/* Nested modifier indicators */}
                      {(def.options||[]).filter(o=>o.subGroupId).map(o => {
                        const sub = (modifierGroupDefs||[]).find(d=>d.id===o.subGroupId);
                        return sub ? <div key={o.id} style={{ fontSize:15, color:'var(--acc)', marginTop:2 }}>↳ If "{o.name}": also shows <strong>{sub.name}</strong></div> : null;
                      })}
                    </div>
                  </div>
                );
              }
              // Instruction step — same drag index-space as the mods (one list, one order).
              const ag = entry.g;
              const def = (instructionGroupDefs||[]).find(g=>g.id===ag.groupId);
              if (!def) return null;
              // Per-assignment min overrides group-def min; either being >0 means required
              const effectiveMin = ag.min ?? def.min ?? 0;
              const isReq = effectiveMin > 0;
              return (
                <div key={ag.groupId} draggable
                  onDragStart={e=>{setDragModIdx(i);beginDrag(e,i);}} onDragOver={e=>dragOver(e,i,overModIdx,setOverModIdx)}
                  onDrop={e=>{e.preventDefault();if(dragModIdx!==null&&dragModIdx!==i)reorderFlow(dragModIdx,i);setDragModIdx(null);setOverModIdx(null);}}
                  onDragEnd={()=>{setDragModIdx(null);setOverModIdx(null);}}
                  style={{ marginBottom:14, opacity:dragModIdx===i?.4:1, border:`1.5px solid ${overModIdx===i?'var(--acc)':'transparent'}`, borderRadius:10, padding:overModIdx===i?'4px':0, transition:'all .1s' }}>
                  <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:8 }}>
                    <div style={{ minWidth:30, minHeight:30, borderRadius:'50%', background:isReq?'var(--red)':'var(--grn)', display:'flex', alignItems:'center', justifyContent:'center', fontSize:15, fontWeight:800, color:'#fff', flexShrink:0 }}>{stepNum}</div>
                    <div style={{ flex:1, minWidth:0 }}>
                      <span style={{ fontSize:15, fontWeight:700, color:'var(--t1)' }}>{def.name}</span>
                      <span style={{ fontSize:15, fontWeight:600, color:isReq?'var(--red)':'var(--grn)', marginLeft:6 }}>{isReq?'required':'optional'} · no charge</span>
                    </div>
                    <button onClick={()=>updateInst(ag.groupId,{min:isReq?0:1})} title={isReq?'Make optional':'Mark as required'}
                      style={{ padding:'3px 9px', borderRadius:6, border:`1px solid ${isReq?'var(--red-b)':'var(--bdr)'}`, background:isReq?'var(--red-d)':'var(--bg3)', color:isReq?'var(--red)':'var(--t3)', cursor:'pointer', fontSize:15, fontWeight:700 }}>{isReq?'Required':'Optional'}</button>
                    <span style={{ fontSize:15, color:'var(--t4)', cursor:'grab' }}>⣿</span>
                    <button onClick={()=>removeInst(ag.groupId)} style={{ minWidth:30,minHeight:30,borderRadius:6,border:'1px solid var(--grn-b)',background:'var(--grn-d)',color:'var(--grn)',cursor:'pointer',fontSize:15,display:'flex',alignItems:'center',justifyContent:'center' }}>×</button>
                  </div>
                  <div style={{ paddingLeft:30 }}>
                    {(def.options||[]).map((opt,oi) => (
                      <span key={oi} style={{ display:'inline-block', marginRight:6, marginBottom:4, padding:'3px 9px', borderRadius:12, fontSize:15, background:'var(--grn-d)', border:'1px solid var(--grn-b)', color:'var(--grn)' }}>{opt}</span>
                    ))}
                  </div>
                </div>
              );
            })}

            {/* Empty state */}
            {!isParent && assignedMods.length===0 && assignedInst.length===0 && (
              <div style={{ padding:'16px', textAlign:'center', color:'var(--t4)', fontSize:15 }}>
                No flow yet. Use the <strong>Modifiers</strong> tab to assign modifier and instruction groups.
              </div>
            )}

            {/* Add modifier/instruction quick-add. v5.8.70: never on the main product of an item
                with sizes (this box used to save there, the hole behind the kiosk's wrong options). */}
            {isParent ? (
              <div style={{ marginTop:8, padding:'10px 12px', background:'var(--bg3)', borderRadius:10, border:'1px solid var(--bdr)', fontSize:15, color:'var(--t3)', lineHeight:1.5 }}>
                To add options, open each size from the item list and use its Modifiers tab.
              </div>
            ) : (
            <div style={{ marginTop:8, padding:'10px 12px', background:'var(--bg3)', borderRadius:10, border:'1px solid var(--bdr)' }}>
              <div style={{ fontSize:15, fontWeight:700, color:'var(--t3)', marginBottom:8 }}>Add to flow</div>
              <div style={{ position:'relative', marginBottom:6 }}>
                <span style={{ position:'absolute', left:9, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', display:'flex' }}><Icon name="search" size={14} /></span>
                <input style={{ ...inp, paddingLeft:28, fontSize:15 }} value={modSearch} onChange={e=>setModSearch(e.target.value)} placeholder="Search modifier groups…"/>
              </div>
              {modSearch && filteredMods.slice(0,4).map(g => (
                <div key={g.id} onClick={()=>addMod(g.id)} style={{ display:'flex', alignItems:'center', gap:8, padding:'6px 10px', marginBottom:4, borderRadius:8, border:'1px solid var(--bdr)', cursor:'pointer', background:'var(--bg2)' }}
                  onMouseEnter={e=>e.currentTarget.style.background='var(--bg3)'} onMouseLeave={e=>e.currentTarget.style.background='var(--bg2)'}>
                  <span style={{ flex:1, fontSize:15, fontWeight:600 }}>{g.name}</span>
                  <span style={{ fontSize:15, fontWeight:700, color:'var(--acc)' }}>+</span>
                </div>
              ))}
            </div>
            )}
          </div>
        )}

        {/* ════ SIZES / VARIANTS ══════════════════════════════════════════ */}
        {sec==='variants' && !isSub && !hasSteps && (
          <div style={{ display:'flex', flexDirection:'column', gap:16 }}>

            {/* Variant label */}
            <div>
              <span style={lbl}>Variant label <span style={{ fontWeight:400, textTransform:'none' }}>(shown as heading in POS picker)</span></span>
              <div style={{ display:'flex', gap:4, flexWrap:'wrap', marginBottom:7 }}>
                {['Size','Serving','Type','Cut','Style','Strength','Format','Portion','Blend','Roast','Weight'].map(l=>{
                  const act=(item.variantLabel||'Size')===l;
                  return <button key={l} onClick={()=>onUpdate({variantLabel:l})} style={{ padding:'3px 9px', borderRadius:12, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:act?700:400, border:`1px solid ${act?'var(--acc)':'var(--bdr)'}`, background:act?'var(--acc-d)':'var(--bg3)', color:act?'var(--acc)':'var(--t3)' }}>{l}</button>;
                })}
              </div>
              <input style={inp} value={item.variantLabel||''} onChange={e=>onUpdate({variantLabel:e.target.value})} placeholder={activeText('Custom label e.g. [[Colour]], Region, Weight…')}/>
              {/* 27 Sep 2026: the label has no database column. It rides Push to POS, carried from
                  this window's product onto the menu read from the database
                  (lib/venueMenuRead.js withItemExtras), as it always did. Unlike the fields above
                  it is not saved as it is typed: the tills get it with the next push. */}
              {!isMock && (item.variantLabel || 'Size') !== 'Size' && (
                <div style={{ fontSize:15, color:'var(--t4)', marginTop:5, lineHeight:1.5 }}>
                  The POS gets this label with the next Push to POS.
                </div>
              )}
            </div>

            {/* Variants list */}
            <div>
              <span style={lbl}>Variants <span style={{ fontWeight:400, textTransform:'none' }}>(each becomes a button on POS)</span></span>
              {variants.length === 0 && (
                <div style={{ padding:'12px', background:'var(--bg3)', borderRadius:9, fontSize:15, color:'var(--t4)', textAlign:'center', marginBottom:8 }}>No variants yet, click "+ Add" below</div>
              )}
              {variants.map((v,vi) => {
                const vp = v.pricing || { base: v.price || 0 };
                return (
                  <div key={v.id} draggable onDragStart={e=>{setDragModIdx(vi);beginDrag(e,vi);}} onDragOver={e=>dragOver(e,vi,overModIdx,setOverModIdx)} onDrop={e=>{e.preventDefault();if(dragModIdx!==null&&dragModIdx!==vi){reorderVariants(dragModIdx,vi);}setDragModIdx(null);setOverModIdx(null);}} onDragEnd={()=>{setDragModIdx(null);setOverModIdx(null);}}
                    style={{ display:'grid', gridTemplateColumns:'18px 1fr 100px 32px', gap:6, alignItems:'center', marginBottom:6, opacity:dragModIdx===vi?.4:1, background:overModIdx===vi?'var(--acc-d)':'transparent', borderRadius:8, padding:'2px 0' }}>
                    <span style={{ fontSize:15, color:'var(--t4)', cursor:'grab', textAlign:'center' }}>⠿</span>
                    <input style={{ ...inp, fontSize:17, fontWeight:600 }} value={v.menuName||v.name||''} onChange={e=>updVariant(v.id,{menuName:e.target.value,name:e.target.value,receiptName:e.target.value,kitchenName:e.target.value})} placeholder={`${item.variantLabel||'Size'} ${vi+1}`}/>
                    <div style={{ position:'relative' }}>
                      <span style={{ position:'absolute', left:8, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', fontWeight:700 }}>{currencySymbol()}</span>
                      <input type="number" step="0.01" min="0" {...selectOnFocus} style={{ ...inp, paddingLeft:20, fontSize:17, fontWeight:700, color:'var(--acc)' }} value={vp.base!==undefined?vp.base:''} placeholder="0.00" onChange={e=>updVariant(v.id,{pricing:{...vp,base:parseFloat(e.target.value)||0},price:parseFloat(e.target.value)||0})}/>
                    </div>
                    <button onClick={()=>removeVariant(v.id)} style={{ width:32, height:34, borderRadius:7, border:'1px solid var(--red-b)', background:'var(--red-d)', color:'var(--red)', cursor:'pointer', fontSize:15, display:'flex', alignItems:'center', justifyContent:'center' }}>×</button>
                  </div>
                );
              })}
              <button onClick={addVariant} style={{ width:'100%', padding:'9px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1.5px dashed var(--bdr2)', color:'var(--t2)', fontSize:15, fontWeight:600, marginTop:4 }}>+ Add {item.variantLabel||'variant'}</button>
            </div>

            {/* POS preview for variants */}
            {variants.length > 0 && (
              <div style={{ padding:'10px 12px', background:'var(--bg2)', borderRadius:10, border:'1px solid var(--bdr)' }}>
                <div style={{ fontSize:15, fontWeight:800, color:'var(--t4)', marginBottom:8 }}>POS preview</div>
                <div style={{ fontSize:15, fontWeight:700, color:'var(--t3)', marginBottom:6 }}>Choose {item.variantLabel||'Size'}</div>
                <div style={{ display:'flex', flexDirection:'column', gap:4 }}>
                  {variants.map(v => {
                    const vp = v.pricing||{base:v.price||0};
                    return (
                      <div key={v.id} style={{ display:'flex', alignItems:'center', gap:8, padding:'6px 10px', borderRadius:8, border:'1.5px solid var(--bdr)', background:'var(--bg3)' }}>
                        <div style={{ width:14,height:14,borderRadius:'50%',border:'2px solid var(--bdr2)',flexShrink:0 }}/>
                        <span style={{ fontSize:15, fontWeight:500, color:'var(--t1)', flex:1 }}>{v.menuName||v.name||'—'}</span>
                        <span style={{ fontSize:17, fontWeight:800, color:'var(--acc)', fontFamily:'var(--font-mono)' }}>{money((vp.base||0))}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

          </div>
        )}

        {/* ════ MODIFIERS ═════════════════════════════════════════════════ */}
        {sec==='modifiers' && !isSub && !hasSteps && (
          <div style={{ display:'flex', flexDirection:'column', gap:20 }}>
            {lockOn('assigned_modifier_groups') && (
              <div role="note" style={{ padding:'8px 10px', borderRadius:8, background:'var(--blu-d, var(--bg3))', fontSize:15, color:'var(--t2)', lineHeight:1.5 }}>
                <Icon name="lock" size={12} style={{ display:'inline-block', verticalAlign:'-2px', marginRight:4 }} />The option groups on this product are set by head office in the Multi site menu, so changes to them here are not saved. Instruction groups (cooking preferences) below stay yours.
              </div>
            )}

            {/* Block modifiers on parent items that have variants */}
            {isParent ? (
              <div style={{ padding:'16px 18px', background:'var(--acc-d)', border:'1.5px solid var(--acc-b)', borderRadius:12 }}>
                <div style={{ fontSize:17, fontWeight:700, color:'var(--acc)', marginBottom:6, display:'flex', alignItems:'center', gap:6 }}><Icon name="warn" size={15} />Assign modifiers to variants, not the parent</div>
                <div style={{ fontSize:15, color:'var(--t2)', lineHeight:1.6 }}>
                  This item has {variants.length} size{variants.length!==1?'s':''} (variants). Modifiers must be assigned to each size individually, not to the parent product. Click a size in the Flow tab to edit its modifiers.
                </div>
              </div>
            ) : (<>
              <MsmLocked on={lockOn('assigned_modifier_groups')} label="Option groups">
              <div>
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10 }}>
                <span style={{ ...lbl, margin:0 }}>Modifier groups</span>
                <span style={{ fontSize:15, color:'var(--t4)', fontWeight:400 }}>paid options, drag to reorder</span>
              </div>

              {/* Assigned groups */}
              {assignedMods.length === 0 ? (
                <div style={{ padding:'10px 12px', background:'var(--bg3)', borderRadius:8, fontSize:15, color:'var(--t4)', marginBottom:10, textAlign:'center' }}>No modifier groups assigned yet</div>
              ) : (
                <div style={{ marginBottom:10 }}>
                  {assignedMods.map((ag, i) => {
                    const def = (modifierGroupDefs||[]).find(g => g.id === ag.groupId);
                    if (!def) return null;
                    const isReq = (def.min||0) > 0; // single source of truth: group def
                    const modeLabel = def.selectionType==='quantity' ? `qty pick, max ${def.max>=99?'∞':def.max}` : isSeveral(def) ? `multi, max ${def.max>=99?'∞':def.max}${isOnceEach(def) ? ', once each' : ''}` : 'pick 1';
                    return (
                      <div key={ag.groupId} draggable
                        onDragStart={e=>{setDragModIdx(i);beginDrag(e,i);}} onDragOver={e=>dragOver(e,i,overModIdx,setOverModIdx)}
                        onDrop={e=>{e.preventDefault();if(dragModIdx!==null&&dragModIdx!==i)reorderMods(dragModIdx,i);setDragModIdx(null);setOverModIdx(null);}}
                        onDragEnd={()=>{setDragModIdx(null);setOverModIdx(null);}}
                        style={{ display:'grid', gridTemplateColumns:'18px 1fr auto', gap:6, alignItems:'center', padding:'8px 10px', marginBottom:5, borderRadius:9, border:`1.5px solid ${overModIdx===i?'var(--acc)':'var(--bdr)'}`, background:overModIdx===i?'var(--acc-d)':'var(--bg3)', opacity:dragModIdx===i?.4:1, cursor:'default' }}>
                        <span style={{ fontSize:15, color:'var(--t4)', cursor:'grab' }}>⠿</span>
                        <div>
                          <div style={{ fontSize:15, fontWeight:700, color:'var(--t1)' }}>{def.name}</div>
                          <div style={{ fontSize:15, color:'var(--t4)' }}>{(def.options||[]).length} options · {isReq?'required':'optional'} · {modeLabel}</div>
                        </div>
                        <button onClick={()=>removeMod(ag.groupId)} style={{ minWidth:32,minHeight:32,borderRadius:6,border:'1px solid var(--red-b)',background:'var(--red-d)',color:'var(--red)',cursor:'pointer',fontSize:16,display:'flex',alignItems:'center',justifyContent:'center' }}>×</button>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Search to add */}
              <div style={{ position:'relative' }}>
                <span style={{ position:'absolute', left:9, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', display:'flex' }}><Icon name="search" size={14} /></span>
                <input style={{ ...inp, paddingLeft:28, fontSize:15 }} value={modSearch} onChange={e=>setModSearch(e.target.value)} placeholder="Search modifier groups to add…"/>
              </div>
              {/* v5.12.86: always list the groups that can be added. Before, the list only appeared on its own with 6 or fewer unassigned groups, so venues with 7 or more saw an empty panel until they typed. */}
              {filteredMods.length > 0 && (
                <div style={{ marginTop:4, border:'1px solid var(--bdr)', borderRadius:8, overflow:'hidden', background:'var(--bg2)' }}>
                  {filteredMods.slice(0,8).map(g => (
                    <div key={g.id} style={{ display:'flex', alignItems:'center', gap:8, padding:'8px 10px', borderBottom:'1px solid var(--bdr)', cursor:'pointer' }} onClick={()=>addMod(g.id)}
                      onMouseEnter={e=>e.currentTarget.style.background='var(--bg3)'} onMouseLeave={e=>e.currentTarget.style.background='transparent'}>
                      <div style={{ flex:1 }}>
                        <div style={{ fontSize:15, fontWeight:600, color:'var(--t1)' }}>{g.name}</div>
                        <div style={{ fontSize:15, color:'var(--t4)' }}>{(g.options||[]).map(o=>o.name||o.label).slice(0,4).join(' · ')}{(g.options||[]).length>4?'…':''}</div>
                      </div>
                      <button style={{ padding:'3px 9px', borderRadius:7, cursor:'pointer', fontFamily:'inherit', background:'var(--acc)', border:'none', color:'#0b0c10', fontSize:15, fontWeight:700 }}>+ Add</button>
                    </div>
                  ))}
                  {filteredMods.length > 8 && <div style={{ padding:'6px 10px', fontSize:15, color:'var(--t4)', textAlign:'center' }}>{filteredMods.length-8} more, type to filter</div>}
                </div>
              )}
              {modSearch && filteredMods.length === 0 && (
                <div style={{ marginTop:4, padding:'8px 10px', fontSize:15, color:'var(--t4)', textAlign:'center', background:'var(--bg3)', borderRadius:8 }}>No matching groups, create one in the Modifier groups tab</div>
              )}
            </div>
            </MsmLocked>

            {/* Instruction groups */}
            <div>
              <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10 }}>
                <span style={{ ...lbl, margin:0 }}>Instruction groups</span>
                <span style={{ fontSize:15, color:'var(--t4)', fontWeight:400 }}>no price change (cooking pref, notes)</span>
              </div>

              {assignedInst.length > 0 && (
                <div style={{ marginBottom:8 }}>
                  {assignedInst.map(gid => {
                    const def = (instructionGroupDefs||[]).find(g=>g.id===gid);
                    if (!def) return null;
                    return (
                      <div key={gid} style={{ display:'flex', alignItems:'center', gap:8, padding:'7px 10px', marginBottom:4, borderRadius:8, border:'1.5px solid var(--grn-b)', background:'var(--grn-d)' }}>
                        <div style={{ flex:1 }}>
                          <div style={{ fontSize:15, fontWeight:700, color:'var(--grn)' }}>{def.name}</div>
                          <div style={{ fontSize:15, color:'var(--grn)', opacity:.7 }}>{(def.options||[]).slice(0,4).join(' · ')}</div>
                        </div>
                        <button onClick={()=>removeInst(gid)} style={{ minWidth:30,minHeight:30,borderRadius:5,border:'1px solid var(--grn-b)',background:'transparent',color:'var(--grn)',cursor:'pointer',fontSize:16,display:'flex',alignItems:'center',justifyContent:'center' }}>×</button>
                      </div>
                    );
                  })}
                </div>
              )}

              <div style={{ position:'relative' }}>
                <span style={{ position:'absolute', left:9, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', display:'flex' }}><Icon name="search" size={14} /></span>
                <input style={{ ...inp, paddingLeft:28, fontSize:15 }} value={instSearch} onChange={e=>setInstSearch(e.target.value)} placeholder="Search instruction groups to add…"/>
              </div>
              {filteredInst.length > 0 && (
                <div style={{ marginTop:4, border:'1px solid var(--bdr)', borderRadius:8, overflow:'hidden', background:'var(--bg2)' }}>
                  {filteredInst.slice(0,6).map(g => (
                    <div key={g.id} style={{ display:'flex', alignItems:'center', gap:8, padding:'7px 10px', borderBottom:'1px solid var(--bdr)', cursor:'pointer' }} onClick={()=>addInst(g.id)}
                      onMouseEnter={e=>e.currentTarget.style.background='var(--bg3)'} onMouseLeave={e=>e.currentTarget.style.background='transparent'}>
                      <div style={{ flex:1 }}>
                        <div style={{ fontSize:15, fontWeight:600, color:'var(--t1)' }}>{g.name}</div>
                        <div style={{ fontSize:15, color:'var(--t4)' }}>{(g.options||[]).slice(0,4).join(' · ')}</div>
                      </div>
                      <button style={{ padding:'3px 9px', borderRadius:7, cursor:'pointer', fontFamily:'inherit', background:'var(--grn)', border:'none', color:'#fff', fontSize:15, fontWeight:700 }}>+ Add</button>
                    </div>
                  ))}
                </div>
              )}
            </div>

          </>)}

          </div>
        )}

        {/* ════ PRICING ════════════════════════════════════════════════════ */}
        {sec==='pricing' && (
          <div style={{ display:'flex', flexDirection:'column', gap:12 }}>
            {isParent && <div style={{ padding:'8px 10px', background:'var(--bg3)', borderRadius:8, fontSize:15, color:'var(--t3)' }}>This item has variants, set prices on each variant in the Variants tab.</div>}
            {/* The base price is edited on the Details tab, beside the name (23 Sep 2026).
                It is shown here as the reference every row below falls back to, so the
                placeholders make sense, but there is one place to change it. */}
            {!isParent && (
              <div style={{ display:'flex', alignItems:'baseline', justifyContent:'space-between', padding:'8px 10px', background:'var(--bg3)', borderRadius:8 }}>
                <span style={{ fontSize:15, color:'var(--t3) ' }}>Base price <span style={{ fontSize:15, color:'var(--t4)' }}>· every price below falls back to it</span></span>
                <span style={{ fontSize:19, fontWeight:800, color:'var(--acc)' }}>{money(p.base||0)} <button onClick={()=>setSec('details')} style={{ marginLeft:8, background:'none', border:'none', color:'var(--t3)', cursor:'pointer', fontSize:15, fontFamily:'inherit', textDecoration:'underline' }}>edit on Details</button></span>
              </div>
            )}
            {/* Multi site menu (17 Oct 2026 verification): head office owns the order type prices
                publish writes; Delivery is a platform price publish never writes, so it stays the
                site's, row by row. */}
            {[
              { k:'dineIn',       label:'Dine-in',        hint:'Leave blank to use base price' },
              { k:'takeaway',     label:activeWord('Takeaway'),       hint:'' },
              { k:'collection',   label:activeWord('Collection'),     hint:'' },
              { k:'delivery',     label:'Delivery',       hint:'' },
              // Drive thru (16 Sep 2026): the resolver reads driveThru, then takeaway, then base.
              { k:'driveThru',    label:'Drive thru',     hint:activeText('Leave blank to use the [[takeaway]] price') },
            ].map(({k,label,hint}) => (
              <MsmLocked key={k} on={k !== 'delivery' && lockOn('pricing')} label={`${label} price`}>
              <div>
                <div style={{ display:'flex', alignItems:'baseline', gap:6, marginBottom:5 }}>
                  <span style={lbl}>{label}</span>
                  {hint && <span style={{ fontSize:15, color:'var(--t4)', fontWeight:400 }}>{hint}</span>}
                </div>
                <div style={{ position:'relative' }}>
                  <span style={{ position:'absolute', left:10, top:'50%', transform:'translateY(-50%)', fontSize:17, color:'var(--t4)', fontWeight:700 }}>{currencySymbol()}</span>
                  <input type="number" step="0.01" min="0" {...selectOnFocus} style={{ ...inp, paddingLeft:26, fontSize:16, fontWeight:400, color:'var(--t1)' }} value={p[k]!==null&&p[k]!==undefined?p[k]:''} placeholder={(k==='driveThru'&&p.takeaway!==null&&p.takeaway!==undefined)?`${p.takeaway} (${activeWord('takeaway')})`:`${p.base||0} (base)`} onChange={e=>fp(k,e.target.value)}/>
                  {p[k]!==null&&p[k]!==undefined&&<button onClick={()=>fp(k,'')} style={{ position:'absolute', right:8, top:'50%', transform:'translateY(-50%)', background:'none', border:'none', color:'var(--t4)', cursor:'pointer', fontSize:17 }}>×</button>}
                </div>
              </div>
              </MsmLocked>
            ))}
          {!isSub && <PerMenuPricingTiers item={item} onUpdate={onUpdate} />}
          </div>
        )}

        {/* ════ TAX ════════════════════════════════════════════════════════ */}
        {sec==='tax' && (
          <TaxSection item={item} onUpdate={onUpdate} markBOChange={markBOChange} lockRate={lockOn('tax_rate_id')} lockOverrides={lockOn('tax_overrides')}/>
        )}

        {/* ════ ALLERGENS & DIETARY ════════════════════════════════════════ */}
        {sec==='allergens' && (
          <MsmLocked on={lockOn('allergens') || lockOn('tags')} label="Allergens and dietary">
          <div>
            <span style={lbl}>Dietary, shows as a badge on the print menu &amp; menu board</span>
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:5, marginBottom:16 }}>
              {DIET_TAGS.map(d=>{
                const on=(item.tags||[]).includes(d.id);
                return (
                  <button key={d.id} onClick={()=>onUpdate({tags:on?(item.tags||[]).filter(x=>x!==d.id):[...(item.tags||[]),d.id]})} style={{ display:'flex', alignItems:'center', gap:7, padding:'7px 9px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', textAlign:'left', border:`1.5px solid ${on?'var(--grn,#2f8f4e)':'var(--bdr)'}`, background:on?'var(--grn-d,rgba(47,143,78,.12))':'var(--bg3)', transition:'all .1s' }}>
                    <div style={{ width:16,height:16,borderRadius:3,border:`2px solid ${on?'var(--grn,#2f8f4e)':'var(--bdr2)'}`,background:on?'var(--grn,#2f8f4e)':'transparent',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>
                      {on&&<div style={{ width:6,height:6,borderRadius:1,background:'#fff' }}/>}
                    </div>
                    <span style={{ fontSize:15, fontWeight:on?700:400, color:on?'var(--grn,#2f8f4e)':'var(--t1)', display:'inline-flex', alignItems:'center', gap:4 }}><Icon name={d.icon} size={13} />{d.label} <b style={{ opacity:.7 }}>{d.badge}</b></span>
                  </button>
                );
              })}
            </div>
            {/* 5.12.57: the venue's own allergen list: the UK 14 as before; at a US venue the 9
                major food allergens, then the other five (stored ids never change). */}
            <span style={lbl}>{allergenWordsNow.allergenEditorHeading}</span>
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:5 }}>
              {allergenOpts.major.map(a=>{
                const on=(item.allergens||[]).includes(a.id);
                return (
                  <button key={a.id} onClick={()=>onUpdate({allergens:on?(item.allergens||[]).filter(x=>x!==a.id):[...(item.allergens||[]),a.id]})} style={{ display:'flex', alignItems:'center', gap:7, padding:'7px 9px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', textAlign:'left', border:`1.5px solid ${on?'var(--red)':'var(--bdr)'}`, background:on?'var(--red-d)':'var(--bg3)', transition:'all .1s' }}>
                    <div style={{ width:16,height:16,borderRadius:3,border:`2px solid ${on?'var(--red)':'var(--bdr2)'}`,background:on?'var(--red)':'transparent',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>
                      {on&&<div style={{ width:6,height:6,borderRadius:1,background:'#fff' }}/>}
                    </div>
                    <span style={{ fontSize:15, fontWeight:on?700:400, color:on?'var(--red)':'var(--t1)' }}>{a.icon} {a.label}</span>
                  </button>
                );
              })}
            </div>
            {allergenOpts.extra.length>0 && <>
            <span style={{ ...lbl, marginTop:12 }}>{allergenWordsNow.allergenEditorExtraHeading}</span>
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:5 }}>
              {allergenOpts.extra.map(a=>{
                const on=(item.allergens||[]).includes(a.id);
                return (
                  <button key={a.id} onClick={()=>onUpdate({allergens:on?(item.allergens||[]).filter(x=>x!==a.id):[...(item.allergens||[]),a.id]})} style={{ display:'flex', alignItems:'center', gap:7, padding:'7px 9px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', textAlign:'left', border:`1.5px solid ${on?'var(--red)':'var(--bdr)'}`, background:on?'var(--red-d)':'var(--bg3)', transition:'all .1s' }}>
                    <div style={{ width:16,height:16,borderRadius:3,border:`2px solid ${on?'var(--red)':'var(--bdr2)'}`,background:on?'var(--red)':'transparent',display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>
                      {on&&<div style={{ width:6,height:6,borderRadius:1,background:'#fff' }}/>}
                    </div>
                    <span style={{ fontSize:15, fontWeight:on?700:400, color:on?'var(--red)':'var(--t1)' }}>{a.icon} {a.label}</span>
                  </button>
                );
              })}
            </div>
            </>}
            {/* v5.11.93 (multi site stock Drop 2): read only, what the stock recipe linked at this
                venue adds (menu_item_stock_facts). Never written by a menu save. */}
            <MenuItemFactsPanel locationId={tabVenue()} menuItemId={item.id} />
          </div>
          </MsmLocked>
        )}

        {/* ════ PIZZA ══════════════════════════════════════════════════════ */}
        {sec==='pizza' && isPizza && (
          <PizzaBuilder item={item} onUpdate={onUpdate} markBOChange={markBOChange}/>
        )}

      </div>

      {/* ── Footer ──────────────────────────────────────────────────────── */}
      <div style={{ padding:'8px 16px', borderTop:'1px solid var(--bdr)', flexShrink:0, display:'flex', gap:8 }}>
        <button onClick={onClone} style={{ flex:1, padding:'7px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'transparent', border:'1px solid var(--acc-b)', color:'var(--acc)', fontSize:15, fontWeight:600 }}>⧉ Clone item</button>
        <button onClick={()=>{if(confirm('Archive this item?'))onArchive();}} style={{ flex:1, padding:'7px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'transparent', border:'1px solid var(--red-b)', color:'var(--red)', fontSize:15, fontWeight:600 }}>Archive item</button>
      </div>
    </div>
  );
}


// ═══════════════════════════════════════════════════════════════════════════
// PIZZA BUILDER
// Full per-item pizza configurator: sizes, bases, crusts, toppings
// pizzaSizes/pizzaBases/pizzaCrusts = null means "use global defaults"
// ═══════════════════════════════════════════════════════════════════════════
function PizzaBuilder({ item, onUpdate, markBOChange }) {
  const [newSizeName, setNewSizeName] = useState('');
  const [newSizePrice, setNewSizePrice] = useState('');

  // Per-item overrides (null = use globals)
  const sizes   = item.pizzaSizes  || PIZZA_SIZES;
  const bases   = item.pizzaBases  || PIZZA_BASES.map(b=>b.id);
  const crusts  = item.pizzaCrusts || PIZZA_CRUSTS.map(c=>c.id);
  const tops    = item.defaultToppings || [];
  const useCustomSizes  = !!item.pizzaSizes;
  const useCustomBases  = !!item.pizzaBases;
  const useCustomCrusts = !!item.pizzaCrusts;

  const u = (patch) => { onUpdate(patch); markBOChange(); };

  const addSize = () => {
    if (!newSizeName.trim()) return;
    const cur = useCustomSizes ? sizes : [...PIZZA_SIZES];
    u({ pizzaSizes: [...cur, { id:`sz-${Date.now()}`, name:newSizeName.trim(), basePrice:parseFloat(newSizePrice)||0 }] });
    setNewSizeName(''); setNewSizePrice('');
  };
  const updateSize = (id, patch) => u({ pizzaSizes: sizes.map(s=>s.id===id?{...s,...patch}:s) });
  const removeSize = (id) => u({ pizzaSizes: sizes.filter(s=>s.id!==id) });

  const toggleBase  = (id) => {
    const cur = useCustomBases  ? [...bases]             : PIZZA_BASES.map(b=>b.id);
    u({ pizzaBases:  cur.includes(id)?cur.filter(x=>x!==id):[...cur,id] });
  };
  const toggleCrust = (id) => {
    const cur = useCustomCrusts ? [...crusts]            : PIZZA_CRUSTS.map(c=>c.id);
    u({ pizzaCrusts: cur.includes(id)?cur.filter(x=>x!==id):[...cur,id] });
  };
  const toggleTop   = (id) => {
    u({ defaultToppings: tops.includes(id)?tops.filter(x=>x!==id):[...tops,id] });
  };

  const sbl = { fontSize:15, fontWeight:700, color:'var(--t2)', display:'block', marginBottom:8, paddingBottom:5, borderBottom:'1px solid var(--bdr)' };
  const badge = (txt, color) => <span style={{ fontSize:15, fontWeight:700, padding:'2px 7px', borderRadius:9, background:`${color}22`, color, border:`1px solid ${color}55`, marginLeft:6 }}>{txt}</span>;

  return (
    <div style={{ display:'flex', flexDirection:'column', gap:22 }}>

      {/* ── SIZES ───────────────────────────────────────────────────── */}
      <div>
        <div style={{ display:'flex', alignItems:'center', marginBottom:8 }}>
          <span style={{ fontSize:15, fontWeight:700, color:'var(--t2)' }}>Sizes & prices</span>
          {badge(useCustomSizes?'Custom':'Global default','var(--acc)')}
          {useCustomSizes && <button onClick={()=>u({pizzaSizes:null})} style={{ marginLeft:'auto', fontSize:15, color:'var(--t4)', background:'none', border:'none', cursor:'pointer', fontFamily:'inherit' }}>Reset to global</button>}
        </div>

        {sizes.map((s,i) => (
          <div key={s.id} style={{ display:'grid', gridTemplateColumns:'1fr 90px 32px', gap:6, marginBottom:6, alignItems:'center' }}>
            <input value={s.name} onChange={e=>updateSize(s.id,{name:e.target.value})} style={{ ...inp, fontSize:15, fontWeight:600 }} placeholder={`Size ${i+1}`}/>
            <div style={{ position:'relative' }}>
              <span style={{ position:'absolute', left:8, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', fontWeight:700 }}>{currencySymbol()}</span>
              <input type="number" step="0.01" min="0" {...selectOnFocus} value={s.basePrice||''} onChange={e=>updateSize(s.id,{basePrice:parseFloat(e.target.value)||0})} style={{ ...inp, paddingLeft:20, fontSize:17, fontWeight:700, color:'var(--acc)' }} placeholder="0.00"/>
            </div>
            <button onClick={()=>removeSize(s.id)} style={{ width:32, height:34, borderRadius:7, border:'1px solid var(--red-b)', background:'var(--red-d)', color:'var(--red)', cursor:'pointer', fontSize:15, display:'flex', alignItems:'center', justifyContent:'center' }}>×</button>
          </div>
        ))}

        <div style={{ display:'grid', gridTemplateColumns:'1fr 90px auto', gap:6, marginTop:4 }}>
          <input value={newSizeName} onChange={e=>setNewSizeName(e.target.value)} onKeyDown={e=>e.key==='Enter'&&addSize()} style={{ ...inp, fontSize:15 }} placeholder={'Size name e.g. Medium 11"'}/>
          <div style={{ position:'relative' }}>
            <span style={{ position:'absolute', left:8, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', fontWeight:700 }}>{currencySymbol()}</span>
            <input type="number" step="0.01" min="0" {...selectOnFocus} value={newSizePrice} onChange={e=>setNewSizePrice(e.target.value)} onKeyDown={e=>e.key==='Enter'&&addSize()} style={{ ...inp, paddingLeft:20, fontSize:15 }} placeholder="0.00"/>
          </div>
          <button onClick={addSize} disabled={!newSizeName.trim()} style={{ padding:'7px 12px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--acc)', border:'none', color:'#0b0c10', fontSize:15, fontWeight:700, opacity:newSizeName.trim()?1:.4 }}>+ Add</button>
        </div>
      </div>

      {/* ── BASES ───────────────────────────────────────────────────── */}
      <div>
        <div style={{ display:'flex', alignItems:'center', marginBottom:8 }}>
          <span style={{ fontSize:15, fontWeight:700, color:'var(--t2)' }}>Available bases</span>
          {badge(useCustomBases?'Custom':'All available','var(--grn)')}
        </div>
        <div style={{ display:'flex', flexWrap:'wrap', gap:6 }}>
          {PIZZA_BASES.map(b => {
            const avail = useCustomBases ? bases.includes(b.id) : true;
            return (
              <button key={b.id} onClick={()=>toggleBase(b.id)} style={{ padding:'6px 12px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:avail?700:400, border:`1.5px solid ${avail?'var(--acc)':'var(--bdr)'}`, background:avail?'var(--acc-d)':'var(--bg3)', color:avail?'var(--acc)':'var(--t3)' }}>
                {avail?'✓ ':''}{b.name}
                {b.allergens.length>0&&<span style={{ fontSize:15, color:'var(--t4)', marginLeft:4, display:'inline-flex', verticalAlign:'middle' }}><Icon name="warn" size={10} /></span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── CRUSTS ──────────────────────────────────────────────────── */}
      <div>
        <div style={{ display:'flex', alignItems:'center', marginBottom:8 }}>
          <span style={{ fontSize:15, fontWeight:700, color:'var(--t2)' }}>Available crusts</span>
          {badge(useCustomCrusts?'Custom':'All available','var(--grn)')}
        </div>
        <div style={{ display:'flex', flexWrap:'wrap', gap:6 }}>
          {PIZZA_CRUSTS.map(c => {
            const avail = useCustomCrusts ? crusts.includes(c.id) : true;
            return (
              <button key={c.id} onClick={()=>toggleCrust(c.id)} style={{ display:'flex', alignItems:'center', gap:5, padding:'6px 12px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:avail?700:400, border:`1.5px solid ${avail?'var(--acc)':'var(--bdr)'}`, background:avail?'var(--acc-d)':'var(--bg3)', color:avail?'var(--acc)':'var(--t3)' }}>
                {avail?'✓ ':''}{c.name}
                {(c.extra||0)>0&&<span style={{ fontSize:15, color:'var(--t4)', fontFamily:'var(--font-mono)' }}>+{money(c.extra)}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── DEFAULT TOPPINGS ────────────────────────────────────────── */}
      <div>
        <div style={{ marginBottom:8 }}>
          <span style={{ fontSize:15, fontWeight:700, color:'var(--t2)' }}>Default toppings</span>
          <div style={{ fontSize:15, color:'var(--t4)', marginTop:3 }}>Pre-selected when customer opens this pizza. They can still add/remove any topping.</div>
        </div>
        <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:5 }}>
          {PIZZA_TOPPINGS.map(t => {
            const on = tops.includes(t.id);
            return (
              <button key={t.id} onClick={()=>toggleTop(t.id)} style={{ display:'flex', alignItems:'center', gap:7, padding:'7px 10px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', textAlign:'left', border:`1.5px solid ${on?t.color||'var(--acc)':'var(--bdr)'}`, background:on?(t.color||'var(--acc)')+'18':'var(--bg3)', transition:'all .1s' }}>
                <div style={{ width:12,height:12,borderRadius:'50%',background:t.color||'var(--acc)',flexShrink:0,boxShadow:on?`0 0 6px ${t.color}88`:'none' }}/>
                <span style={{ fontSize:15, fontWeight:on?700:400, color:on?t.color||'var(--acc)':'var(--t1)', flex:1 }}>{t.name}</span>
                {t.price>0&&<span style={{ fontSize:15, color:'var(--t4)', fontFamily:'var(--font-mono)' }}>+{money(t.price)}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {/* ── POS PREVIEW ─────────────────────────────────────────────── */}
      <div style={{ padding:'12px', background:'var(--bg2)', borderRadius:10, border:'1px solid var(--bdr)' }}>
        <div style={{ fontSize:15, fontWeight:800, color:'var(--t4)', marginBottom:8 }}>Order flow preview</div>
        <div style={{ fontSize:15, color:'var(--t3)', lineHeight:2, marginBottom:4 }}>
          1. Choose size: <strong style={{ color:'var(--t1)' }}>{sizes.map(s=>s.name).join(' / ')}</strong><br/>
          2. Choose base: <strong style={{ color:'var(--t1)' }}>{(useCustomBases?PIZZA_BASES.filter(b=>bases.includes(b.id)):PIZZA_BASES).map(b=>b.name).join(' / ')}</strong><br/>
          3. Choose crust: <strong style={{ color:'var(--t1)' }}>{(useCustomCrusts?PIZZA_CRUSTS.filter(c=>crusts.includes(c.id)):PIZZA_CRUSTS).map(c=>c.name).join(' / ')}</strong><br/>
          4. Toppings: <strong style={{ color:'var(--t1)' }}>{tops.length?PIZZA_TOPPINGS.filter(t=>tops.includes(t.id)).map(t=>t.name).join(', '):'None pre-selected'}</strong>
        </div>
      </div>

    </div>
  );
}



// ═══════════════════════════════════════════════════════════════════════════
// MODIFIER GROUPS TAB
// Drag to reorder groups + options. Options support nested subGroupId.
// ═══════════════════════════════════════════════════════════════════════════
// The id stamp for "Make a copy for this site's own products" (kept out of the render body).
const copyStamp = () => Date.now();

function ModifiersTab() {
  const { modifierGroupDefs:groups, addModifierGroupDef, updateModifierGroupDef,
          updateModifierGroupOption,
          removeModifierGroupDef, reorderModifierGroupDefs, markBOChange, showToast } = useStore();
  const [selId, setSelId]     = useState(null);
  const [newName, setNewName] = useState('');
  const [newOpt, setNewOpt]   = useState({ name:'', price:'' });
  const [itemSearch, setItemSearch] = useState('');
  const { menuItems, menuCategories, updateMenuItem } = useStore();
  // v5.9.41 — Peter, 22 Sep 2026: "no way to search modifiers", and "within the
  // modifier group you can attach them to products multiple products at once...
  // normally you would connect 1 modifier groups to multiple products".
  const [groupSearch, setGroupSearch] = useState('');
  const [attachSearch, setAttachSearch] = useState('');
  const [attachCat, setAttachCat] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  const [dragGIdx, setDragGIdx] = useState(null);
  const [overGIdx, setOverGIdx] = useState(null);
  const [dragOIdx, setDragOIdx] = useState(null);
  const [overOIdx, setOverOIdx] = useState(null);

  const sel = groups?.find(g=>g.id===selId);
  const upd = patch => { updateModifierGroupDef(selId,patch); markBOChange(); };
  // Groups set up two levels deep before 30 Dec 2026: warned, never changed for the site.
  const deep = useMemo(() => deepChains(groups||[]), [groups]);
  const deepIds = useMemo(() => new Set(deep.flatMap(c => [c.childId, c.grandId])), [deep]);
  const selDeep = sel ? deep.filter(c => c.parentId===sel.id || c.childId===sel.id || c.grandId===sel.id) : [];
  const nest = sel ? nestedChoices(groups||[], sel.id) : { blocked:false, choices:[] };
  // Multi site menu (design 3.2 and the design review): a group head office manages shows read
  // only (the store refuses it too), cannot be deleted here, and offers the site a way out: a copy
  // of its own, with this site's own products moved onto it. null = not managed.
  const msmLockSt = useMsmLockState();
  const openMsm = useContext(MsmOpenCtx);
  const glock = sel ? groupLock(msmLockSt, sel.id) : null;
  const [msmConfirm, msmConfirmDialog] = useConfirm();
  const copyForOwn = async () => {
    if (!sel) return;
    const usesSel = (i) => (i.assignedModifierGroups || []).some(a => (a && typeof a === 'object' ? a.groupId : a) === sel.id);
    const own = (menuItems || []).filter(i => !i.archived && usesSel(i) && !isMsmManaged(i.id));
    const name = `${sel.name} (this site)`;
    // It changes this site's products straight away (not a draft): ask first, naming them (design 6.6).
    const shown = own.slice(0, 5).map(i => i.menuName || i.name).filter(Boolean);
    const yes = await msmConfirm({
      title: `Make "${name}"?`,
      words: own.length
        ? `This makes "${name}" and moves ${own.length} of this site's own product${own.length === 1 ? '' : 's'} onto it now: ${shown.join(', ')}${own.length > 5 ? ` and ${own.length - 5} more` : ''}. Head office's group stays on its products.`
        : `This makes "${name}" for this site. No product moves onto it yet. Head office's group stays on its products.`,
      yes: own.length ? `Make it and move ${own.length}` : 'Make it', no: 'Not now',
    });
    if (!yes) return;
    const stamp = copyStamp();
    const id = `mgd-${stamp}`;
    // eslint-disable-next-line no-unused-vars
    const { id: _oldId, updated_at, updatedAt, ...rest } = sel;
    addModifierGroupDef({ ...rest, id, name, options: (sel.options || []).map((o, i) => ({ ...o, id: `opt-${stamp}-${i}` })) });
    for (const it of own) {
      updateMenuItem(it.id, { assignedModifierGroups: (it.assignedModifierGroups || []).map(a => ((a && typeof a === 'object' ? a.groupId : a) === sel.id ? (typeof a === 'string' ? id : { ...a, groupId: id }) : a)) });
    }
    markBOChange();
    showToast?.(own.length
      ? `Copied as "${name}" and moved ${own.length} of this site's own product${own.length === 1 ? '' : 's'} onto it. Change the copy as you like; head office's group stays on its products.`
      : `Copied as "${name}". Put it on this site's own products, then change it as you like.`);
    setTimeout(() => setSelId(id), 30);
  };

  // ── one group → many products (lib/menu/modifierAttach.js holds the rules) ──
  const shownGroups = matchGroups(groups||[], groupSearch);
  const searching   = groupSearch.trim().length > 0;
  const carrying    = sel ? itemsCarrying(menuItems||[], sel.id) : [];
  const offerable   = sel ? matchItems(attachableItems(menuItems||[]), { search:attachSearch, categoryId:attachCat, all:menuItems||[] }) : [];
  // A product with sizes never shows its OWN modifiers at the till: the variants
  // modal configures the size. So ticking the product means all of its sizes.
  // 5.12.28: a product whose option groups head office sets (Multi site menu) cannot take the group
  // here: the store would refuse it and the press would look done. Such rows are shown locked, never
  // picked, and the result line names how many were left.
  const optionLocked = (id) => { const l = itemLock(msmLockSt, id); return !!l && l.locked('assigned_modifier_groups'); };
  const targetSplit = sel ? splitLockedTargets(expandPicks(menuItems||[], [...picked]), optionLocked) : { free: [], locked: [] };
  const realTargets = targetSplit.free;
  const pickedIds   = [...picked];
  const togglePick  = id => setPicked(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const clearPicked = () => setPicked(new Set());

  const applyAttach = () => {
    if (!sel || !realTargets.length) return;
    const patches = attachPatches(menuItems||[], sel.id, realTargets);
    for (const { id, patch } of patches) updateMenuItem(id, patch);
    if (patches.length) markBOChange();
    const lockedWords = lockedResultLine(targetSplit.locked.length);
    showToast?.(attachResultLine(patches.length, realTargets.length - patches.length) + (lockedWords ? ' ' + lockedWords : ''), lockedWords ? 'warning' : undefined);
    clearPicked();
  };

  const detachOne = itemId => {
    if (!sel) return;
    if (optionLocked(itemId)) { showToast?.(lockedResultLine(1), 'warning'); return; }
    const patches = detachPatches(menuItems||[], sel.id, [itemId]);
    for (const { id, patch } of patches) updateMenuItem(id, patch);
    if (patches.length) { markBOChange(); showToast?.('Taken off that product.'); }
  };

  // A different group means a different question: never carry a selection across.
  useEffect(() => { setPicked(new Set()); setAttachSearch(''); setAttachCat(''); }, [selId]);

  const addGroup = () => {
    if (!newName.trim()) return;
    addModifierGroupDef({ name:newName.trim(), min:0, max:1, selectionType:'single', options:[] });
    markBOChange(); setNewName('');
    setTimeout(()=>setSelId(useStore.getState().modifierGroupDefs?.slice(-1)[0]?.id),30);
  };

  const addOpt = () => {
    if (!newOpt.name.trim()) return;
    const opt = { id:`opt-${Date.now()}`, name:newOpt.name.trim(), price:parseFloat(newOpt.price)||0 };
    upd({ options:[...(sel.options||[]),opt] });
    setNewOpt({name:'',price:''});
  };

  const delOpt  = oid => upd({ options:(sel.options||[]).filter(o=>o.id!==oid) });
  const updOpt  = (oid,patch) => {
    // A nested group inside a nested group never shows on any ordering screen: refuse it.
    if (patch && patch.subGroupId && wouldNestTooDeep(groups||[], selId, oid, patch.subGroupId)) { showToast?.(NESTED_WORDS.refused, 'error'); return; }
    updateModifierGroupOption(selId, oid, patch);
    markBOChange();
  };

  const reorderOpts = (from, to) => {
    const arr = [...(sel.options||[])];
    const [m] = arr.splice(from,1); arr.splice(to,0,m);
    upd({ options:arr });
  };

  const maxUnlimited = !sel?.max || sel.max >= 99;

  return (
    <div style={{ display:'flex', height:'100%', overflow:'hidden' }}>
      {msmConfirmDialog}

      {/* ── Left: group list ─────────────────────────────────────── */}
      <div style={{ width:310, borderRight:'1px solid var(--bdr)', display:'flex', flexDirection:'column', overflow:'hidden' }}>
        <div style={{ padding:'10px 12px', borderBottom:'1px solid var(--bdr)', flexShrink:0 }}>
          <div style={{ fontSize:17, fontWeight:800, color:'var(--t1)', marginBottom:4 }}>Modifier groups</div>
          <div style={{ fontSize:15, color:'var(--t3)', lineHeight:1.5, marginBottom:8 }}>Paid options. Create here, assign to items via the item editor → Modifiers tab. Drag to reorder.</div>
          <div style={{ display:'flex', gap:6 }}>
            <input style={{ ...inp, flex:1, fontSize:15, padding:'6px 10px' }} value={newName} onChange={e=>setNewName(e.target.value)} onKeyDown={e=>e.key==='Enter'&&addGroup()} placeholder="Group name e.g. Sides"/>
            <button onClick={addGroup} disabled={!newName.trim()} style={{ padding:'6px 14px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--acc)', border:'none', color:'#0b0c10', fontSize:17, fontWeight:700, opacity:newName.trim()?1:.4 }}>+</button>
          </div>
          {/* Search, by group name OR by an option inside it: somebody looking for
              oat milk is looking for the Milk group. */}
          <div style={{ position:'relative', marginTop:6 }}>
            <span style={{ position:'absolute', left:8, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', display:'flex' }}><Icon name="search" size={13} /></span>
            <input style={{ ...inp, paddingLeft:26, fontSize:15, padding:'6px 10px 6px 26px' }} value={groupSearch}
              onChange={e=>setGroupSearch(e.target.value)} placeholder="Search groups or options…" autoComplete="off"/>
            {searching && (
              <button onClick={()=>setGroupSearch('')} style={{ position:'absolute', right:6, top:'50%', transform:'translateY(-50%)', background:'none', border:'none', color:'var(--t4)', cursor:'pointer', fontSize:16 }}>×</button>
            )}
          </div>
          {searching && (
            <div style={{ fontSize:15, color:'var(--t4)', marginTop:5 }}>
              {shownGroups.length} of {(groups||[]).length}. Clear the search to drag and reorder.
            </div>
          )}
        </div>
        <div style={{ flex:1, overflowY:'auto', padding:'6px' }}>
          {shownGroups.map((g)=>{
            // The reorder indexes the REAL list, never the filtered one, or a
            // drag while searching would move the wrong group.
            const gi = (groups||[]).indexOf(g);
            return (
            <div key={g.id} draggable={!searching}
              onDragStart={e=>{ if(searching) return; setDragGIdx(gi);beginDrag(e,gi);}} onDragOver={e=>{ if(!searching) dragOver(e,gi,overGIdx,setOverGIdx); }}
              onDrop={e=>{e.preventDefault();if(dragGIdx!==null&&dragGIdx!==gi){reorderModifierGroupDefs(dragGIdx,gi);markBOChange();/* v5.5.834: was the only modifier-group mutation missing this, add/edit/delete all mark, so a reorder alone never lit the "Push to POS" badge */}setDragGIdx(null);setOverGIdx(null);}}
              onDragEnd={()=>{setDragGIdx(null);setOverGIdx(null);}}
              onClick={()=>setSelId(g.id===selId?null:g.id)}
              style={{ display:'flex', alignItems:'center', gap:7, padding:'8px 10px', marginBottom:3, borderRadius:9, cursor:'pointer',
                border:`1.5px solid ${selId===g.id?'var(--acc)':overGIdx===gi?'var(--acc-b)':'var(--bdr)'}`,
                background:selId===g.id?'var(--acc-d)':overGIdx===gi?'var(--bg3)':'transparent',
                opacity:dragGIdx===gi?.4:1 }}>
              <span style={{ fontSize:15, color:'var(--t4)', cursor:'grab', flexShrink:0 }}>⠿</span>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontSize:15, fontWeight:700, color:selId===g.id?'var(--acc)':'var(--t1)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{g.name}</div>
                {deepIds.has(g.id) && <div style={{ fontSize:15, fontWeight:700, color:'var(--red)', marginTop:1 }}>Nested too deep</div>}
                <div style={{ fontSize:15, color:'var(--t4)', marginTop:1 }}>{(g.options||[]).length} opts · {g.min>0?'required':'optional'}{groupLock(msmLockSt, g.id) ? <>{' · '}<Icon name="lock" size={9} style={{ display:'inline-block', verticalAlign:'-1px', marginRight:2 }} />head office</> : ''}</div>
              </div>
              {groupLock(msmLockSt, g.id)
                ? <span title="Managed by head office in the Multi site menu, so it cannot be deleted here" style={{ width:20, textAlign:'center', fontSize:15, flexShrink:0 }}><Icon name="lock" size={12} style={{ display:'inline-block' }} /></span>
                : <button onClick={e=>{e.stopPropagation();if(confirm(`Remove "${g.name}"?`)){removeModifierGroupDef(g.id);if(selId===g.id)setSelId(null);markBOChange();}}} style={{ minWidth:28,minHeight:28,borderRadius:5,border:'1px solid var(--red-b)',background:'var(--red-d)',color:'var(--red)',cursor:'pointer',fontSize:15,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>×</button>}
            </div>
          );})}
          {searching && shownGroups.length===0 && <div style={{ textAlign:'center', padding:'24px 8px', color:'var(--t4)', fontSize:15 }}>Nothing matches “{groupSearch}”</div>}
          {(!groups||groups.length===0)&&<div style={{ textAlign:'center', padding:'32px 8px', color:'var(--t4)', fontSize:15 }}>No modifier groups yet</div>}
        </div>
      </div>

      {/* ── Right: editor ────────────────────────────────────────── */}
      {sel ? (
        <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden' }}>

          {/* Header */}
          <div style={{ padding:'12px 16px', borderBottom:'1px solid var(--bdr)', background:'var(--bg1)', flexShrink:0 }}>
            {glock && <MsmLockBanner kind="group" kept={glock.kept} onOpen={openMsm} action={{ label:"Make a copy for this site's own products", onClick:copyForOwn }} />}
            {selDeep.length > 0 && (
              <div role="alert" style={{ marginBottom:10, padding:'10px 12px', borderRadius:10, border:'1.5px solid var(--red-b)', background:'var(--red-d)', color:'var(--red)', fontSize:15, lineHeight:1.5 }}>
                <div style={{ fontWeight:800 }}>{NESTED_WORDS.hidden}</div>
                {selDeep.map(c => <div key={`${c.parentId}|${c.childId}|${c.grandId}`}>{chainWords(c)}</div>)}
                <div>Set the nested group to None on the option that opens it.</div>
              </div>
            )}
            <fieldset disabled={!!glock} style={{ border:'none', padding:0, margin:0, minWidth:0, opacity: glock ? 0.62 : 1 }}>
            <input style={{ ...inp, fontSize:16, fontWeight:800, border:'none', background:'transparent', padding:'0 0 10px', color:'var(--t1)' }} value={sel.name} onChange={e=>upd({name:e.target.value})} placeholder="Group name"/>

            {/* ── UNIFIED SELECTION MODE PICKER ── */}
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr', gap:6, marginBottom:10 }}>
              {[
                { id:'single',   label:'Pick 1',         hint:'Customer picks exactly one option',          icon:'◉' },
                // 5.12.112: the hint said "each selectable once", which was never true on the POS or the kiosk
                // (a second tap adds another). The tick box below is what makes it once each.
                { id:'multiple', label:'Pick many',       hint:'Several options. Check the box below for each only once', icon:'checkSquare' },
                { id:'quantity', label:'Pick with qty',   hint:'Same option can be chosen more than once',   icon:'＋' },
              ].map(mode => {
                const act = sel.selectionType === mode.id || (!sel.selectionType && mode.id === 'single') || (mode.id === 'multiple' && isOnceEach(sel));
                return (
                  <button key={mode.id} onClick={()=>{
                    if (act) return;   // already this kind: keep its numbers and its once each tick
                    // v5.5.34: when switching to 'quantity' mode (Pick with qty),
                    // default min to match max. Quantity-mode is for fixed-size
                    // containers like "Box of 3" / "Box of 6" where the customer
                    // MUST pick exactly that many. Defaulting min to max means the
                    // operator only has to set max — the rule "pick exactly N"
                    // is implied. They can still drop min for "between 1 and N"
                    // ranges if needed. Single and multiple modes preserve old
                    // default of min:sel.min||0 (optional).
                    const newMax = mode.id==='single' ? 1 : (sel.max||1)===1 ? 3 : (sel.max||3);
                    const newMin = mode.id==='quantity' ? newMax : (sel.min||0);
                    upd({ selectionType: mode.id, max: newMax, min: newMin });
                  }} style={{ padding:'8px 8px 7px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', textAlign:'left', border:`2px solid ${act?'var(--acc)':'var(--bdr)'}`, background:act?'var(--acc-d)':'var(--bg3)' }}>
                    <div style={{ fontSize:15, marginBottom:3 }}>{hasIcon(mode.icon) ? <Icon name={mode.icon} size={15} /> : mode.icon}</div>
                    <div style={{ fontSize:15, fontWeight:700, color:act?'var(--acc)':'var(--t2)' }}>{mode.label}</div>
                    <div style={{ fontSize:15, color:'var(--t4)', lineHeight:1.4 }}>{mode.hint}</div>
                  </button>
                );
              })}
            </div>

            {/* 5.12.112 (Peter, 26 Nov 2026: "they can select multiple but only one of each"): only under
                Pick many. Off = as before, the same option can be tapped again on the POS and the kiosk. */}
            {isSeveral(sel) && (
              <label data-testid="mm-group-once-each" style={{ display:'flex', alignItems:'flex-start', gap:8, marginBottom:10, padding:'7px 10px', borderRadius:8, background:'var(--bg3)', border:'1px solid var(--bdr)', cursor:'pointer' }}>
                <input type="checkbox" checked={isOnceEach(sel)} onChange={e=>upd({ selectionType: e.target.checked ? ONCE_EACH : 'multiple' })} style={{ marginTop:2 }}/>
                <span>
                  <span style={{ display:'block', fontSize:15, fontWeight:700, color:'var(--t1)' }}>Each option only once</span>
                  <span style={{ display:'block', fontSize:15, color:'var(--t4)', lineHeight:1.4 }}>Checked: a customer can pick several options, but never the same one twice. Not checked: tapping an option again adds another.</span>
                </span>
              </label>
            )}

            {/* ── REQUIRED / OPTIONAL + MIN + MAX ── */}
            <div style={{ display:'flex', flexDirection:'column', gap:6 }}>

              {/* Optional / Required toggle — always shown */}
              <div style={{ display:'flex', gap:5 }}>
                {[[false,'Optional, skip if desired'],[true,'Required, must pick']].map(([req,label])=>{
                  const act = req ? (sel.min||0)>0 : !(sel.min>0);
                  return <button key={label} onClick={()=>upd({ min: req ? (sel.selectionType==='single' ? 1 : (sel.min>1?sel.min:1)) : 0 })}
                    style={{ flex:1, padding:'6px 8px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', textAlign:'center',
                      border:`1.5px solid ${act?'var(--acc)':'var(--bdr)'}`, background:act?'var(--acc-d)':'var(--bg3)',
                      fontSize:15, fontWeight:act?700:400, color:act?'var(--acc)':'var(--t3)' }}>{label}</button>;
                })}
              </div>

              {/* Min picks — only shown for multi/quantity when required */}
              {sel.selectionType !== 'single' && (sel.min||0) > 0 && (
                <div style={{ display:'flex', alignItems:'center', gap:5, padding:'6px 10px', borderRadius:8, background:'var(--bg3)', border:'1px solid var(--bdr)' }}>
                  <span style={{ fontSize:15, color:'var(--t4)', flexShrink:0 }}>Min picks:</span>
                  {[1,2,3,4,5].map(v => {
                    const act = (sel.min||1) === v;
                    const valid = v <= (sel.max>=99 ? 99 : (sel.max||3));
                    if (!valid) return null;
                    return <button key={v} onClick={()=>upd({min:v})} style={{ minWidth:36, minHeight:36, borderRadius:7, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:act?700:400, border:`1px solid ${act?'var(--acc)':'var(--bdr)'}`, background:act?'var(--acc-d)':'var(--bg3)', color:act?'var(--acc)':'var(--t3)', flexShrink:0 }}>{v}</button>;
                  })}
                  <PickNumBox value={sel.min||1} min={1} max={sel.max>=99?50:sel.max||3}
                    style={{ ...inp, width:48, padding:'3px 5px', fontSize:15 }}
                    onCommit={v=>upd({min:v})}/>
                  <span style={{ fontSize:15, color:'var(--t4)', flexShrink:0 }}>of {sel.max>=99?'∞':sel.max||3}</span>
                </div>
              )}

              {/* Max picks — only shown for multi/quantity */}
              {sel.selectionType !== 'single' && (
                <div style={{ display:'flex', alignItems:'center', gap:5 }}>
                  <span style={{ fontSize:15, color:'var(--t4)', flexShrink:0 }}>Max picks:</span>
                  {[['2',2],['3',3],['4',4],['5',5],['∞',99]].map(([l,v])=>{
                    const act = v===99 ? (sel.max||0)>=99 : (sel.max||3)===v;
                    return <button key={l} onClick={()=>upd({max:v, min: (sel.min||0)>v&&v<99?v:sel.min||0})} style={{ minWidth:36, minHeight:36, borderRadius:7, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:act?700:400, border:`1px solid ${act?'var(--acc)':'var(--bdr)'}`, background:act?'var(--acc-d)':'var(--bg3)', color:act?'var(--acc)':'var(--t3)', flexShrink:0 }}>{l}</button>;
                  })}
                  <PickNumBox value={(sel.max||3)>=99?null:(sel.max||3)} min={2} max={50}
                    style={{ ...inp, width:48, padding:'3px 5px', fontSize:15 }}
                    onCommit={v=>upd({max:v, min:(sel.min||0)>v?v:sel.min||0})}/>
                </div>
              )}
            </div>
            </fieldset>
          </div>

          {/* Options */}
          <div style={{ flex:1, overflowY:'auto', padding:'14px 16px' }}>
            <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10 }}>
              <span style={{ fontSize:15, fontWeight:700, color:'var(--t3)' }}>Options</span>
              <span style={{ fontSize:15, color:'var(--t4)' }}>{glock ? <><Icon name="lock" size={9} style={{ display:'inline-block', verticalAlign:'-1px', marginRight:2 }} />set by head office</> : 'drag to reorder · nested = links to another group'}</span>
            </div>
            <fieldset disabled={!!glock} style={{ border:'none', padding:0, margin:0, minWidth:0, opacity: glock ? 0.62 : 1 }}>

            {(sel.options||[]).map((opt,oi)=>(
              <div key={opt.id} draggable
                onDragStart={e=>{setDragOIdx(oi);beginDrag(e,oi);}} onDragOver={e=>dragOver(e,oi,overOIdx,setOverOIdx)}
                onDrop={e=>{e.preventDefault();if(dragOIdx!==null&&dragOIdx!==oi)reorderOpts(dragOIdx,oi);setDragOIdx(null);setOverOIdx(null);}}
                onDragEnd={()=>{setDragOIdx(null);setOverOIdx(null);}}
                style={{ marginBottom:8, padding:'8px 10px', borderRadius:10, border:`1px solid ${overOIdx===oi?'var(--acc)':'var(--bdr)'}`, background:'var(--bg2)', opacity:dragOIdx===oi?.4:1 }}>
                <div style={{ display:'grid', gridTemplateColumns:'14px 36px 1fr 90px auto', gap:6, alignItems:'center' }}>
                  <span style={{ fontSize:15, color:'var(--t4)', cursor:'grab' }}>⠿</span>
                  {/* Option image: the picture the kiosk shows (lib/menuRules optionPicture). The option's
                      own picture, else the item it is LINKED to (itemId), else a sub item of the same
                      name only when it has no link (resolveOptionItem). 15 Dec 2026: this used the name
                      only, so two sub items with the same name showed the wrong one's picture. */}
                  <div style={{ width:36, height:36, borderRadius:7, overflow:'hidden', border:'1px solid var(--bdr)', background:'var(--bg3)', display:'flex', alignItems:'center', justifyContent:'center', flexShrink:0, position:'relative' }}>
                    {(() => {
                      const img = optionPicture(opt, resolveOptionItem(opt, menuItems || []));
                      return img
                        ? <img src={img} style={{ width:'100%', height:'100%', objectFit:'cover' }} alt="" />
                        : <span style={{ opacity:.3, display:'flex' }}><Icon name="image" size={12} /></span>;
                    })()}
                  </div>
                  <input style={{ ...inp, fontSize:17, fontWeight:600 }} value={opt.name} onChange={e=>updOpt(opt.id,{name:e.target.value})} placeholder="Option name"/>
                  <div style={{ position:'relative' }}>
                    <span style={{ position:'absolute', left:8, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', fontWeight:700 }}>{currencySymbol()}</span>
                    {/* Database fence stage 1 (fix round 3, 19 Sep): min="0" is only a hint to
                        the spinner, so a typed minus sign saved a minus priced option in
                        silence. A minus price is a real setting (a venue may price "No cheese"
                        at -0.50 and the server honours it), but it takes money off every bill
                        that carries it, so it is confirmed once when the box is left. */}
                    <input type="number" step="0.01" min="0" {...selectOnFocus} style={{ ...inp, paddingLeft:20, fontSize:15, color:'var(--acc)' }} value={opt.price||''} placeholder="0.00"
                      onChange={e=>updOpt(opt.id,{price:parseFloat(e.target.value)||0})}
                      onBlur={e=>{
                        const v = parseFloat(e.target.value) || 0;
                        if (v >= 0) return;
                        const ok = window.confirm(activeText(`"${opt.name || 'This option'}" is priced ${money(v)}. A minus price takes money OFF the [[bill]] every time a customer picks it. Is that what you want?`));
                        if (!ok) updOpt(opt.id,{price:0});
                      }}/>
                  </div>
                  <button onClick={()=>delOpt(opt.id)} style={{ width:28,height:34,borderRadius:7,border:'1px solid var(--red-b)',background:'var(--red-d)',color:'var(--red)',cursor:'pointer',fontSize:17,display:'flex',alignItems:'center',justifyContent:'center' }}>×</button>
                </div>

                {/* Nested sub-group selector */}
                <div style={{ marginTop:7, paddingTop:7, borderTop:'1px solid var(--bdr)', display:'flex', alignItems:'center', gap:7 }}>
                  <span style={{ fontSize:15, fontWeight:700, color:'var(--t4)', flexShrink:0 }}>↳ Nested group:</span>
                  {nest.blocked && !opt.subGroupId
                    ? <span style={{ fontSize:15, color:'var(--t4)', flex:1 }}>{NESTED_WORDS.cantOpen}</span>
                    : <select value={opt.subGroupId||''} onChange={e=>updOpt(opt.id,{subGroupId:e.target.value||undefined})}
                    style={{ ...inp, fontSize:15, padding:'3px 7px', flex:1, color:opt.subGroupId?'var(--acc)':'var(--t4)' }}>
                    <option value="">None, no sub-options</option>
                    {/* Never a group that opens a group of its own (one level only). One set up before the rule stays shown so it can be set to None. */}
                    {nest.choices.map(g=><option key={g.id} value={g.id}>{g.name}</option>)}
                    {opt.subGroupId && !nest.choices.some(g=>g.id===opt.subGroupId) && (groups||[]).some(g=>g.id===opt.subGroupId) &&
                      <option value={opt.subGroupId}>{(groups||[]).find(g=>g.id===opt.subGroupId)?.name} (too deep)</option>}
                  </select>}
                  {opt.subGroupId && <span style={{ fontSize:15, color:'var(--acc)', fontWeight:700, flexShrink:0 }}>▼ shows when selected</span>}
                </div>
              </div>
            ))}

            {/* Add option — must come from Items list */}
            <div style={{ marginTop:6, padding:'10px 12px', background:'var(--bg3)', borderRadius:10, border:'1.5px dashed var(--bdr2)' }}>
              <div style={{ fontSize:15, fontWeight:700, color:'var(--t3)', marginBottom:6 }}>Add option from Items list</div>
              <div style={{ fontSize:15, color:'var(--t4)', marginBottom:8, lineHeight:1.5 }}>
                Items must be created in the <strong style={{ color:'var(--t2)' }}>Items tab</strong> with type <strong style={{ color:'var(--t2)' }}>Sub item</strong> before being added here.
              </div>
              <div style={{ position:'relative', marginBottom:6 }}>
                <span style={{ position:'absolute', left:8, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', display:'flex' }}><Icon name="search" size={13} /></span>
                <input style={{ ...inp, paddingLeft:26, fontSize:15 }} value={itemSearch} onChange={e=>setItemSearch(e.target.value)} placeholder="Search sub-items by name…" autoComplete="off"/>
              </div>
              {itemSearch && (() => {
                const subItems = (menuItems||[])
                  .filter(it => it.type === 'subitem' && !it.archived)
                  .filter(it => (it.menuName||it.name||'').toLowerCase().includes(itemSearch.toLowerCase()))
                  .filter(it => !(sel.options||[]).some(o => o.name === (it.menuName||it.name)));
                if (subItems.length === 0) return (
                  <div style={{ fontSize:15, color:'var(--t4)', textAlign:'center', padding:'8px 0' }}>
                    No sub-items match, <span style={{ color:'var(--acc)', fontWeight:600 }}>create it in Items tab first</span>
                  </div>
                );
                return (
                  <div style={{ maxHeight:180, overflowY:'auto', display:'flex', flexDirection:'column', gap:3 }}>
                    {subItems.slice(0,20).map(it => {
                      const name = it.menuName || it.name || 'Unnamed';
                      const price = it.pricing?.base ?? it.price ?? 0;
                      return (
                        <button key={it.id} onClick={()=>{
                          upd({ options:[...(sel.options||[]), { id:`opt-${Date.now()}-${it.id}`, name, price, itemId: it.id }] });
                          setItemSearch('');
                        }} style={{ display:'flex', alignItems:'center', justifyContent:'space-between', padding:'7px 10px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--bg2)', border:'1px solid var(--bdr)', fontSize:15, color:'var(--t1)', textAlign:'left' }}
                        onMouseEnter={e=>e.currentTarget.style.borderColor='var(--acc)'}
                        onMouseLeave={e=>e.currentTarget.style.borderColor='var(--bdr)'}>
                          <span style={{ fontWeight:600 }}>{name}</span>
                          <span style={{ color:'var(--acc)', fontFamily:'var(--font-mono)', fontSize:15, flexShrink:0 }}>
                            {price > 0 ? `${money(price)}` : 'Free'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                );
              })()}
              {!itemSearch && (menuItems||[]).filter(it=>it.type==='subitem'&&!it.archived).length === 0 && (
                <div style={{ fontSize:15, color:'var(--t4)', textAlign:'center', padding:'4px 0' }}>
                  No sub-items yet, create them in the <strong>Items tab</strong> with type Sub item
                </div>
              )}
            </div>

            </fieldset>

            {/* ── ON THESE PRODUCTS ─────────────────────────────────────────
                Peter, 22 Sep 2026: "normally you would connect 1 modifier group
                to multiple products". Until now the only route was the other way
                round, one product at a time: for a 223 item menu that is an
                afternoon. The rules live in lib/menu/modifierAttach.js. */}
            <div style={{ marginTop:14, padding:'12px 14px', background:'var(--bg2)', borderRadius:10, border:'1px solid var(--bdr)' }}>
              <div style={{ display:'flex', alignItems:'baseline', justifyContent:'space-between', marginBottom:8 }}>
                <div style={{ fontSize:15, fontWeight:800, color:'var(--t1)' }}>On these products</div>
                <div style={{ fontSize:15, color:'var(--t3)' }}>
                  {carrying.length === 0 ? 'Not on any product yet' : carrying.length === 1 ? 'On 1 product' : `On ${carrying.length} products`}
                </div>
              </div>

              {carrying.length > 0 && (
                <div style={{ display:'flex', flexWrap:'wrap', gap:5, marginBottom:10 }}>
                  {carrying.map(it => (
                    <span key={it.id} style={{ display:'inline-flex', alignItems:'center', gap:6, padding:'4px 8px', borderRadius:7, background:'var(--acc-d)', border:'1px solid var(--acc-b)', fontSize:15, color:'var(--t1)' }}>
                      {displayNameOf(it, menuItems||[])}{optionLocked(it.id) ? <Icon name="lock" size={11} /> : ''}
                      <button onClick={()=>detachOne(it.id)} title={optionLocked(it.id) ? 'Head office sets the option groups on this product in the Multi site menu' : 'Take it off this product'}
                        style={{ background:'none', border:'none', color:'var(--t3)', cursor:'pointer', fontSize:15, lineHeight:1, padding:0 }}>×</button>
                    </span>
                  ))}
                </div>
              )}

              <div style={{ display:'flex', gap:6, marginBottom:8 }}>
                <div style={{ position:'relative', flex:1 }}>
                  <span style={{ position:'absolute', left:8, top:'50%', transform:'translateY(-50%)', fontSize:15, color:'var(--t4)', display:'flex' }}><Icon name="search" size={13} /></span>
                  <input style={{ ...inp, paddingLeft:26, fontSize:15 }} value={attachSearch}
                    onChange={e=>setAttachSearch(e.target.value)} placeholder="Search products by name…" autoComplete="off"/>
                </div>
                <select style={{ ...inp, fontSize:15, maxWidth:170 }} value={attachCat} onChange={e=>setAttachCat(e.target.value)}>
                  <option value="">Every category</option>
                  {/* 5.12.27: a category's words are its label (c.name never existed, so every row was blank). */}
                  {attachCatOptions(menuCategories||[]).map(c => <option key={c.id} value={c.id}>{c.words}</option>)}
                </select>
              </div>

              {offerable.length === 0 ? (
                <div style={{ fontSize:15, color:'var(--t4)', textAlign:'center', padding:'10px 0' }}>
                  No products match. Sub items and sizes are never listed: a sub item IS an option, and a size takes its options from its parent.
                </div>
              ) : (
                <>
                  <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:6 }}>
                    <button onClick={()=>setPicked(new Set(offerable.filter(it=>!carrying.some(c=>c.id===it.id) && !optionLocked(it.id)).map(it=>it.id)))}
                      style={{ background:'none', border:'none', color:'var(--acc)', cursor:'pointer', fontSize:15, fontWeight:700, padding:0 }}>
                      Select all {offerable.length} shown
                    </button>
                    {pickedIds.length > 0 && (
                      <button onClick={clearPicked} style={{ background:'none', border:'none', color:'var(--t3)', cursor:'pointer', fontSize:15, padding:0 }}>Clear</button>
                    )}
                  </div>
                  <div style={{ maxHeight:240, overflowY:'auto', display:'flex', flexDirection:'column', gap:2, marginBottom:10 }}>
                    {offerable.map(it => {
                      const sizes = it.parentId ? [] : sizesOf(menuItems||[], it.id);
                      // A product with sizes stands for its sizes, so it counts as
                      // "already on" only when EVERY size has the group.
                      const has = sizes.length
                        ? sizes.every(sz => carrying.some(c => c.id === sz.id))
                        : carrying.some(c => c.id === it.id);
                      const on  = picked.has(it.id);
                      const locked = !has && optionLocked(it.id);
                      return (
                        <label key={it.id} title={locked ? 'Head office sets the option groups on this product in the Multi site menu' : undefined}
                          style={{ display:'flex', alignItems:'center', gap:8, padding:'6px 9px', borderRadius:7, cursor:(has || locked)?'default':'pointer',
                          background: on ? 'var(--acc-d)' : 'transparent', border:`1px solid ${on ? 'var(--acc-b)' : 'transparent'}`, opacity: (has || locked) ? .55 : 1,
                          marginLeft: it.parentId ? 14 : 0 }}>
                          <input type="checkbox" checked={has || on} disabled={has || locked} onChange={()=>togglePick(it.id)} style={{ width:14, height:14 }}/>
                          <span style={{ fontSize:15, color:'var(--t1)', flex:1, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                            {displayNameOf(it, menuItems||[])}
                          </span>
                          {sizes.length > 0 && !has && !locked && <span style={{ fontSize:15, color:'var(--t3)' }}>all {sizes.length} sizes</span>}
                          {has && <span style={{ fontSize:15, color:'var(--t4)' }}>already on</span>}
                          {locked && <span style={{ fontSize:15, color:'var(--t4)', display:'inline-flex', alignItems:'center', gap:3 }}><Icon name="lock" size={9} />head office</span>}
                        </label>
                      );
                    })}
                  </div>
                  <button onClick={applyAttach} disabled={!realTargets.length}
                    style={{ width:'100%', padding:'9px 14px', borderRadius:9, cursor:realTargets.length?'pointer':'default', fontFamily:'inherit',
                      background: realTargets.length ? 'var(--acc)' : 'var(--bg3)', border:'none', color: realTargets.length ? '#0b0c10' : 'var(--t4)', fontSize:16, fontWeight:800 }}>
                    {attachButtonLabel(realTargets.length)}
                  </button>
                  <div style={{ fontSize:15, color:'var(--t4)', marginTop:6, lineHeight:1.5 }}>
                    Each product keeps its own settings for this group, and anything that already has it is left alone.
                    A product with variants goes on <strong style={{ color:'var(--t3)' }}>every variant</strong>, because that is where the POS reads options from. Choose a single variant to do just one.
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      ) : (
        <div style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', flexDirection:'column', gap:8, color:'var(--t4)' }}>
          <div style={{ fontSize:40, opacity:.12 }}>⊕</div>
          <div style={{ fontSize:17, fontWeight:600, color:'var(--t3)' }}>Select a group to edit</div>
          <div style={{ fontSize:15, color:'var(--t4)' }}>Or create a new group above</div>
        </div>
      )}
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// INSTRUCTION GROUPS TAB
// Drag to reorder groups and options within groups.
// ═══════════════════════════════════════════════════════════════════════════
function InstructionsTab() {
  const { instructionGroupDefs:groups, addInstructionGroupDef, updateInstructionGroupDef,
          removeInstructionGroupDef, reorderInstructionGroupDefs, markBOChange } = useStore();
  const [selId, setSelId]     = useState(null);
  const [newName, setNewName] = useState('');
  const [newOpt, setNewOpt]   = useState('');
  const [dragGIdx, setDragGIdx] = useState(null);
  const [overGIdx, setOverGIdx] = useState(null);
  const [dragOIdx, setDragOIdx] = useState(null);
  const [overOIdx, setOverOIdx] = useState(null);

  const sel = groups?.find(g=>g.id===selId);
  const upd = patch => { updateInstructionGroupDef(selId,patch); markBOChange(); };
  const addGroup = () => { if(!newName.trim())return; addInstructionGroupDef({name:newName.trim(),options:[]}); markBOChange(); setNewName(''); setTimeout(()=>setSelId(useStore.getState().instructionGroupDefs?.slice(-1)[0]?.id),30); };
  const addOpt   = () => { if(!newOpt.trim())return; upd({options:[...(sel.options||[]),newOpt.trim()]}); setNewOpt(''); };
  const reorderOpts = (from, to) => {
    const arr=[...(sel.options||[])]; const [m]=arr.splice(from,1); arr.splice(to,0,m); upd({options:arr});
  };

  return (
    <div style={{ display:'flex', height:'100%', overflow:'hidden' }}>

      {/* ── Left: group list ─────────────────────────────────────── */}
      <div style={{ width:310, borderRight:'1px solid var(--bdr)', display:'flex', flexDirection:'column', overflow:'hidden' }}>
        <div style={{ padding:'10px 12px', borderBottom:'1px solid var(--bdr)', flexShrink:0 }}>
          <div style={{ fontSize:17, fontWeight:800, color:'var(--t1)', marginBottom:4 }}>Instruction groups</div>
          <div style={{ fontSize:15, color:'var(--t3)', lineHeight:1.5, marginBottom:8 }}>Preparation choices (no price change). Drag to reorder. Assign to items via Modifiers tab.</div>
          <div style={{ display:'flex', gap:6 }}>
            <input style={{ ...inp, flex:1, fontSize:15, padding:'6px 10px' }} value={newName} onChange={e=>setNewName(e.target.value)} onKeyDown={e=>e.key==='Enter'&&addGroup()} placeholder="e.g. Cooking preference"/>
            <button onClick={addGroup} disabled={!newName.trim()} style={{ padding:'6px 14px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--acc)', border:'none', color:'#0b0c10', fontSize:17, fontWeight:700, opacity:newName.trim()?1:.4 }}>+</button>
          </div>
        </div>
        <div style={{ flex:1, overflowY:'auto', padding:'6px' }}>
          {(groups||[]).map((g,gi)=>(
            <div key={g.id} draggable
              onDragStart={e=>{setDragGIdx(gi);beginDrag(e,gi);}} onDragOver={e=>dragOver(e,gi,overGIdx,setOverGIdx)}
              onDrop={e=>{e.preventDefault();if(dragGIdx!==null&&dragGIdx!==gi)reorderInstructionGroupDefs(dragGIdx,gi);setDragGIdx(null);setOverGIdx(null);}}
              onDragEnd={()=>{setDragGIdx(null);setOverGIdx(null);}}
              onClick={()=>setSelId(g.id===selId?null:g.id)}
              style={{ display:'flex', alignItems:'center', gap:7, padding:'8px 10px', marginBottom:3, borderRadius:9, cursor:'pointer',
                border:`1.5px solid ${selId===g.id?'var(--grn)':overGIdx===gi?'var(--grn-b)':'var(--bdr)'}`,
                background:selId===g.id?'var(--grn-d)':overGIdx===gi?'var(--bg3)':'transparent',
                opacity:dragGIdx===gi?.4:1 }}>
              <span style={{ fontSize:15, color:'var(--t4)', cursor:'grab', flexShrink:0 }}>⠿</span>
              <div style={{ flex:1, minWidth:0 }}>
                <div style={{ fontSize:15, fontWeight:700, color:selId===g.id?'var(--grn)':'var(--t1)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{g.name}</div>
                <div style={{ fontSize:15, color:'var(--t4)', marginTop:1 }}>{(g.options||[]).slice(0,3).join(' · ')}{(g.options||[]).length>3?'…':''}</div>
              </div>
              <button onClick={e=>{e.stopPropagation();if(confirm(`Remove "${g.name}"?`)){removeInstructionGroupDef(g.id);if(selId===g.id)setSelId(null);markBOChange();}}} style={{ minWidth:28,minHeight:28,borderRadius:5,border:'1px solid var(--red-b)',background:'var(--red-d)',color:'var(--red)',cursor:'pointer',fontSize:15,display:'flex',alignItems:'center',justifyContent:'center',flexShrink:0 }}>×</button>
            </div>
          ))}
          {(!groups||groups.length===0)&&<div style={{ textAlign:'center', padding:'32px 8px', color:'var(--t4)', fontSize:15 }}>No instruction groups yet</div>}
        </div>
      </div>

      {/* ── Right: editor ────────────────────────────────────────── */}
      {sel ? (
        <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden' }}>
          <div style={{ padding:'12px 16px', borderBottom:'1px solid var(--bdr)', background:'var(--bg1)', flexShrink:0 }}>
            <input style={{ ...inp, fontSize:16, fontWeight:800, border:'none', background:'transparent', padding:'0 0 6px', color:'var(--t1)' }} value={sel.name} onChange={e=>upd({name:e.target.value})}/>
            <div style={{ fontSize:15, color:'var(--t3)', marginTop:2 }}>Printed on kitchen ticket. Customer picks one, no price change.</div>
          </div>
          <div style={{ flex:1, overflowY:'auto', padding:'14px 16px' }}>
            <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:10 }}>
              <span style={{ fontSize:15, fontWeight:700, color:'var(--t3)' }}>Options</span>
              <span style={{ fontSize:15, color:'var(--t4)' }}>drag to reorder</span>
            </div>

            {(sel.options||[]).map((opt,oi)=>(
              <div key={oi} draggable
                onDragStart={e=>{setDragOIdx(oi);beginDrag(e,oi);}} onDragOver={e=>dragOver(e,oi,overOIdx,setOverOIdx)}
                onDrop={e=>{e.preventDefault();if(dragOIdx!==null&&dragOIdx!==oi)reorderOpts(dragOIdx,oi);setDragOIdx(null);setOverOIdx(null);}}
                onDragEnd={()=>{setDragOIdx(null);setOverOIdx(null);}}
                style={{ display:'grid', gridTemplateColumns:'14px 1fr auto', gap:7, marginBottom:6, alignItems:'center',
                  background:overOIdx===oi?'var(--bg3)':'transparent', borderRadius:8, padding:'2px 0', opacity:dragOIdx===oi?.4:1 }}>
                <span style={{ fontSize:15, color:'var(--t4)', cursor:'grab', textAlign:'center' }}>⠿</span>
                <input style={inp} value={opt} onChange={e=>{const o=[...(sel.options||[])];o[oi]=e.target.value;upd({options:o});}}/>
                <button onClick={()=>upd({options:(sel.options||[]).filter((_,idx)=>idx!==oi)})} style={{ width:30,height:36,borderRadius:7,border:'1px solid var(--red-b)',background:'var(--red-d)',color:'var(--red)',cursor:'pointer',fontSize:17,display:'flex',alignItems:'center',justifyContent:'center' }}>×</button>
              </div>
            ))}

            <div style={{ display:'flex', gap:7, marginTop:8 }}>
              <input style={{ ...inp, flex:1 }} value={newOpt} onChange={e=>setNewOpt(e.target.value)} onKeyDown={e=>e.key==='Enter'&&addOpt()} placeholder="e.g. Rare, Medium rare, Well done"/>
              <button onClick={addOpt} disabled={!newOpt.trim()} style={{ padding:'7px 14px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr2)', color:'var(--t2)', fontSize:15, fontWeight:600, opacity:newOpt.trim()?1:.4 }}>+ Add</button>
            </div>
          </div>
        </div>
      ) : (
        <div style={{ flex:1, display:'flex', alignItems:'center', justifyContent:'center', flexDirection:'column', gap:8 }}>
          <div style={{ opacity:.12, display:'flex' }}><Icon name="note" size={40} /></div>
          <div style={{ fontSize:17, fontWeight:600, color:'var(--t3)' }}>Select a group to edit</div>
        </div>
      )}
    </div>
  );
}


// ── Edit Category Modal ───────────────────────────────────────────────────────
function CatModal({ cat, roots, onSave, onDelete, onClose }) {
  // v5.7.33: taxProfileId rides the form.
  // 27 Sep 2026 (Peter: "I archived choc babychino but its still on the menu board"): Save sends
  // ONLY the fields changed in this form (lib/categoryForm.js), never all seven. A window that
  // renamed a category used to put back the tax profile another window had set since it opened.
  const [opened] = useState(() => categoryFormOf(cat));
  const [f, setF] = useState(opened);
  const set = (k,v) => setF(p=>({...p,[k]:v}));
  const { taxProfiles, venueDefaultTaxProfileId } = useStore();
  const activeProfiles = (taxProfiles || []).filter(p => p.active !== false);
  const venueProfile = activeProfiles.find(p => p.id === venueDefaultTaxProfileId) || null;
  const COURSES = [{v:0,l:'Immediate',hint:'Drinks, bread, fires instantly with order'},{v:1,l:'Course 1',hint:activeText('[[Starters]] / first plates')},{v:2,l:'Course 2',hint:activeWord('Mains')},{v:3,l:'Course 3',hint:'Desserts'}];
  return (
    <div className="modal-back" onClick={e=>e.target===e.currentTarget&&onClose()}>
      <div style={{ background:'var(--bg1)', border:'1px solid var(--bdr2)', borderRadius:18, width:'100%', maxWidth:480, maxHeight:'90vh', overflowY:'auto', padding:'20px', boxShadow:'var(--sh3)' }}>
        <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:14 }}>
          <div style={{ fontSize:15, fontWeight:800, color:'var(--t1)' }}>Edit category</div>
          <button onClick={onClose} style={{ background:'none', border:'none', color:'var(--t4)', cursor:'pointer', fontSize:20 }}>×</button>
        </div>
        <div style={{ display:'flex', flexDirection:'column', gap:10 }}>
          <div><span style={lbl}>Name</span><input style={inp} value={f.label} onChange={e=>set('label',e.target.value)} autoFocus/></div>
          <CategoryPhotoField cat={cat}/>
          <div><span style={lbl}>Accounting group</span><input style={inp} value={f.accountingGroup} onChange={e=>set('accountingGroup',e.target.value)} placeholder="e.g. Food, Beverages"/></div>
          <div><span style={lbl}>Icon</span><div style={{ display:'flex', gap:3, flexWrap:'wrap' }}>{ICONS.map(ic=><button key={ic} onClick={()=>set('icon',ic)} style={{ minWidth:36,minHeight:36,borderRadius:7,border:`1.5px solid ${f.icon===ic?'var(--acc)':'var(--bdr)'}`,background:f.icon===ic?'var(--acc-d)':'var(--bg3)',cursor:'pointer',fontSize:17,display:'flex',alignItems:'center',justifyContent:'center',color:'var(--t2)' }}><EmojiIcon value={ic} fallback="utensils" size={15} /></button>)}</div></div>
          <div><span style={lbl}>{activeWord('Colour')}</span><div style={{ display:'flex', gap:5, flexWrap:'wrap' }}>{COLOURS.map(c=><button key={c} onClick={()=>set('color',c)} style={{ width:20,height:20,borderRadius:'50%',background:c,border:'none',cursor:'pointer',outline:f.color===c?'3px solid var(--t1)':'none',outlineOffset:2 }}/>)}</div></div>
          <div>
            <span style={lbl}>Default course</span>
            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:5 }}>
              {COURSES.map(({v,l,hint})=>(
                <button key={v} onClick={()=>set('defaultCourse',v)} style={{ padding:'7px 10px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', textAlign:'left', border:`2px solid ${f.defaultCourse===v?'var(--acc)':'var(--bdr)'}`, background:f.defaultCourse===v?'var(--acc-d)':'var(--bg3)' }}>
                  <div style={{ fontSize:15, fontWeight:700, color:f.defaultCourse===v?'var(--acc)':'var(--t2)', display:'flex', alignItems:'center', gap:5 }}><Icon name={v===0?'bolt':'hash'} size={12} />{l}</div>
                  <div style={{ fontSize:15, color:'var(--t4)', marginTop:2 }}>{hint}</div>
                </button>
              ))}
            </div>
          </div>
          <div><span style={lbl}>Parent</span>
            <select value={f.parentId} onChange={e=>set('parentId',e.target.value)} style={{ ...inp, cursor:'pointer' }}>
              <option value="">Root category</option>
              {roots.filter(r=>r.id!==cat.id).map(r=><option key={r.id} value={r.id}>Subcategory of: {r.label}</option>)}
            </select>
          </div>
          {/* v5.7.33: tax profile assignment — setup only, nothing charges with it yet */}
          {activeProfiles.length > 0 && (
            <div><span style={lbl}>Tax profile</span>
              <select value={f.taxProfileId} onChange={e=>set('taxProfileId',e.target.value)} style={{ ...inp, cursor:'pointer' }}>
                <option value="">{venueProfile ? `None of its own: follows ${profileLabel(venueProfile)}` : 'Inherit venue default'}</option>
                {activeProfiles.map(p=><option key={p.id} value={p.id}>{profileLabel(p)}</option>)}
              </select>
              <div style={{ fontSize:15, color:'var(--t4)', marginTop:4, lineHeight:1.5 }}>
                Items in this category charge through this profile unless the item has its own profile or its own rate.
              </div>
            </div>
          )}
        </div>
        <div style={{ display:'flex', gap:7, marginTop:14 }}>
          <button onClick={()=>{if(confirm('Delete?'))onDelete();}} style={{ padding:'8px 12px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', background:'var(--red-d)', border:'1px solid var(--red-b)', color:'var(--red)', fontSize:15, fontWeight:600 }}>Delete</button>
          <button onClick={onClose} style={{ flex:1, padding:'8px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr2)', color:'var(--t2)', fontSize:15 }}>Cancel</button>
          <button onClick={()=>onSave(categoryFormPatch(opened, f))} disabled={!f.label.trim()} style={{ flex:2, padding:'8px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', background:'var(--acc)', border:'none', color:'#0b0c10', fontSize:17, fontWeight:800, opacity:f.label.trim()?1:.4 }}>Save</button>
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// MOVE CATEGORY MODAL — reliable nesting/unnesting via dropdown
// ═══════════════════════════════════════════════════════════════════════════
function MoveCatModal({ cat, allCats, onSave, onClose }) {
  const roots = allCats.filter(c => !c.parentId && c.id !== cat.id);
  const [parentId, setParentId] = useState(cat.parentId || '');
  return (
    <div className="modal-back" onClick={e=>e.target===e.currentTarget&&onClose()}>
      {/* v5.5.960: maxHeight + scrollable option list. With 20+ root categories the
          list ran past the viewport, the Move/Cancel buttons went off-page and the
          modal body had no scroll, the picker was unusable at Wing Fest scale. */}
      <div style={{ background:'var(--bg1)', border:'1px solid var(--bdr2)', borderRadius:18, width:'100%', maxWidth:380, padding:'20px', boxShadow:'var(--sh3)', maxHeight:'85vh', display:'flex', flexDirection:'column' }}>
        <div style={{ fontSize:15, fontWeight:800, color:'var(--t1)', marginBottom:4, flexShrink:0 }}>Move "{cat.label}"</div>
        <div style={{ fontSize:15, color:'var(--t3)', marginBottom:16, flexShrink:0 }}>Choose where this category sits in the hierarchy.</div>
        <div style={{ display:'flex', flexDirection:'column', gap:8, marginBottom:20, overflowY:'auto', flex:1, minHeight:0, paddingRight:4 }}>
          <div onClick={()=>setParentId('')} style={{ display:'flex', alignItems:'center', gap:10, padding:'10px 12px', borderRadius:10, border:`2px solid ${parentId===''?'var(--acc)':'var(--bdr)'}`, background:parentId===''?'var(--acc-d)':'var(--bg3)', cursor:'pointer' }}>
            <div style={{ width:18,height:18,borderRadius:'50%',border:`2px solid ${parentId===''?'var(--acc)':'var(--bdr2)'}`,background:parentId===''?'var(--acc)':'transparent',flexShrink:0 }}/>
            <div>
              <div style={{ fontSize:15, fontWeight:700, color:parentId===''?'var(--acc)':'var(--t1)' }}>Root category</div>
              <div style={{ fontSize:15, color:'var(--t4)' }}>Appears at the top level of the menu</div>
            </div>
          </div>
          {roots.map(r=>(
            <div key={r.id} onClick={()=>setParentId(r.id)} style={{ display:'flex', alignItems:'center', gap:10, padding:'10px 12px', borderRadius:10, border:`2px solid ${parentId===r.id?'var(--acc)':'var(--bdr)'}`, background:parentId===r.id?'var(--acc-d)':'var(--bg3)', cursor:'pointer' }}>
              <div style={{ width:18,height:18,borderRadius:'50%',border:`2px solid ${parentId===r.id?'var(--acc)':'var(--bdr2)'}`,background:parentId===r.id?'var(--acc)':'transparent',flexShrink:0 }}/>
              <div>
                <div style={{ fontSize:15, fontWeight:700, color:parentId===r.id?'var(--acc)':'var(--t1)', display:'flex', alignItems:'center', gap:5 }}>{r.icon && <EmojiIcon value={r.icon} fallback="utensils" size={13} />}{r.label}</div>
                <div style={{ fontSize:15, color:'var(--t4)' }}>Nest as subcategory of {r.label}</div>
              </div>
            </div>
          ))}
        </div>
        <div style={{ display:'flex', gap:8, flexShrink:0 }}>
          <button onClick={onClose} style={{ flex:1, padding:'9px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr2)', color:'var(--t2)', fontSize:15 }}>Cancel</button>
          <button onClick={()=>onSave(parentId||null)} style={{ flex:2, padding:'9px', borderRadius:9, cursor:'pointer', fontFamily:'inherit', background:'var(--acc)', border:'none', color:'#0b0c10', fontSize:17, fontWeight:800 }}>Move here</button>
        </div>
      </div>
    </div>
  );
}

// ═══════════════════════════════════════════════════════════════════════════
// QUICK SCREEN MANAGER
// Drag items from the full menu onto a 16-slot grid — order and selection
// persists to store and reflects on POS ⚡ tab immediately
// ═══════════════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════════════
// QUICK SCREEN MANAGER — Multiple named screens, variable grid, click-to-add
// ═══════════════════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════════════════
// QUICK SCREEN MANAGER — single grid, drag or click to add
// ═══════════════════════════════════════════════════════════════════════════
function QuickScreenManager() {
  const { menuItems, menuCategories, quickScreenIds, setQuickScreenIds, showToast, markBOChange,
          quickScreenMode, setQuickScreenMode, quickScreenAuto, setQuickScreenAuto } = useStore();
  const [catFilter, setCatFilter] = useState('');
  const [search, setSearch]       = useState('');
  const [dragSrc, setDragSrc]     = useState(null);
  const [overSlot, setOverSlot]   = useState(null);
  const [ranking, setRanking]     = useState(false);   // v5.5.962 recompute in flight

  const COLS  = 4;
  const SLOTS = 16;
  const slots = Array.from({ length: SLOTS }, (_, i) => quickScreenIds[i] || null);

  const allItems = menuItems.filter(i => !i.archived && !isOptionOnlyItem(i) && !i.parentId);
  const roots    = menuCategories.filter(c => !c.parentId && !c.isSpecial).sort((a,b)=>(a.sortOrder||0)-(b.sortOrder||0));

  const listItems = allItems
    .filter(i => {
      if (catFilter) {
        const subIds = menuCategories.filter(c=>c.parentId===catFilter).map(c=>c.id);
        const inCat = i.cat===catFilter||(i.cats||[]).includes(catFilter)||subIds.includes(i.cat)||subIds.some(s=>(i.cats||[]).includes(s));
        if (!inCat) return false;
      }
      if (search) return (i.menuName||i.name||'').toLowerCase().includes(search.toLowerCase());
      return true;
    })
    .sort(compareMenuItems);

  const catFor = item => menuCategories.find(c => c.id === item?.cat);

  // 27 Sep 2026: the Quick Screen as the DATABASE holds it, read when this section opens, is the
  // compare and set base for the saves here. The store's list can be the last push's rather than
  // the database's (a venue whose saved list is empty), and the first save after signing in was
  // then refused as "changed in another window" when nothing had changed. A saved list that
  // differs from the one on screen is shown instead, so a drag never starts from an old grid.
  const dbBase = useRef(null);
  useEffect(() => {
    if (isMock) return undefined;
    let live = true;
    readQuickScreenIds().then((r) => {
      if (!live || !r?.ok) return;
      dbBase.current = r.ids;
      const shown = (useStore.getState().quickScreenIds || []).filter(Boolean);
      if (r.ids.length && JSON.stringify(r.ids) !== JSON.stringify(shown)) setQuickScreenIds(r.ids);
    }).catch(() => {});
    return () => { live = false; };
  }, [setQuickScreenIds]);

  const save = async (newIds) => {
    const filtered = newIds.filter(Boolean);
    const prevIds  = quickScreenIds;
    setQuickScreenIds(filtered);
    markBOChange();
    if (isMock) return true;
    // 27 Sep 2026: compare and set by value (db.saveQuickScreenIds). The grid is saved whole, so
    // a window left open used to put back the grid it loaded over one saved elsewhere since.
    // This window's saves go one at a time, each checked against what the one before it saved.
    // They run in the menu write chain (runInMenuWriteQueue), so Push to POS waits for a save
    // still on its way (whenMenuWritesIdle) and sends the grid as saved, never the one before.
    // With a time limit (MENU_WAIT_MS): the chain holds every category and menu save too.
    const run = runInMenuWriteQueue(async () => {
      const base = dbBase.current != null ? dbBase.current : prevIds.filter(Boolean);
      try { return await withTimeout(saveQuickScreenIds(filtered, { base }), MENU_WAIT_MS, 'Quick Screen save'); }
      catch (e) { return { ok: false, outcome: 'error', error: e }; }
    });
    const res = await run;
    if (res.outcome === 'conflict') {
      if (Array.isArray(res.ids)) dbBase.current = res.ids;
      reportSave('quick screen', new Error('Quick Screen: changed in another window since this page loaded, so this change was not saved'));
      setQuickScreenIds(res.ids || prevIds);   // the grid the tills will get, as it is saved
      showToast('The Quick Screen was changed in another window since this page loaded. Your change was NOT saved; the latest is showing now. Make it again if it is still needed.', 'error', 9000);
      return false;
    }
    if (res.ok) dbBase.current = res.outcome === 'noop' && Array.isArray(res.ids) ? res.ids : filtered;
    const err = res.ok ? null : (res.error || new Error('Quick Screen was not saved'));
    reportSave('quick screen', err);   // v5.5.962: was a silent console.error swallow
    if (err) {
      console.error('[QuickScreen] save failed:', err.message);
      setQuickScreenIds(prevIds);      // the tills keep the grid that is actually stored
      showToast('Quick Screen was NOT saved, check you\'re signed in, then try again', 'error');
      return false;
    }
    return true;
  };

  // v5.5.962 Smart Quick Screen — mode switch + best-seller recompute.
  // Ranking runs HERE (Back Office) and is stored on the location row; the till
  // only ever reads the small stored lists, so it stays fast and offline-safe.
  const RANK_DAYS = 28;
  const saveSmart = async (mode, auto) => {
    const prevMode = quickScreenMode;
    const prevAuto = quickScreenAuto;
    setQuickScreenMode(mode);
    if (auto !== undefined) setQuickScreenAuto(auto);
    markBOChange();
    if (isMock) return true;
    let err = null;
    try {
      // 27 Sep 2026: in the menu write chain (runInMenuWriteQueue), as the Quick Screen list save
      // above is, so Push to POS waits for a mode save still on its way (whenMenuWritesIdle) and
      // reads the mode as saved, never the one before. With the same time limit (MENU_WAIT_MS):
      // the chain holds every category and menu save too. Out of time is a failed save.
      err = await runInMenuWriteQueue(() => withTimeout((async () => {
        const locId = await getLocationId();
        // Was a bare `return false`: no report, no toast, and the optimistic mode
        // switch left in place, so an unresolved location looked like a mode change.
        if (!locId || locId === 'loc-demo' || !supabase) throw new Error('Could not resolve location');
        const patch = { quick_screen_mode: mode };
        if (auto !== undefined) patch.quick_screen_auto = auto;
        const { data, error } = await supabase.from('locations').update(patch).eq('id', locId).select('id');
        return error || (!data?.length ? new Error('Quick Screen settings update matched 0 rows') : null);
      })(), MENU_WAIT_MS, 'Quick Screen mode save'));
    } catch (e) { err = e; }
    reportSave('quick screen', err);
    if (err) {
      setQuickScreenMode(prevMode);
      if (auto !== undefined) setQuickScreenAuto(prevAuto);
      showToast('Quick Screen settings NOT saved, check connection', 'error');
      return false;
    }
    return true;
  };

  const recompute = async (mode = quickScreenMode) => {
    if (isMock) {
      await saveSmart(mode);   // still switch the mode locally in demo
      showToast('Demo mode, no sales history to rank', 'info');
      return;
    }
    setRanking(true);
    try {
      const locId = await getLocationId();
      const since = new Date(Date.now() - RANK_DAYS * 864e5).toISOString();
      // Same fetch shape the AI shift assistant uses; voided checks are filtered
      // client-side (a .neq would also drop rows with NULL status).
      const { data, error } = await supabase
        .from('closed_checks')
        .select('items, closed_at, status')
        .eq('location_id', locId)
        .gte('closed_at', since)
        .order('closed_at', { ascending: false })
        .limit(5000);
      if (error) throw error;
      const checks = (data || []).filter(c => c.status !== 'voided');
      // v5.5.963: checkout lines carry the variant CHILD's id ("Half"/"Large") —
      // map to the master so a product ranks by all its variants combined.
      // Sub-items (modifier options) keep their own id.
      const byId = new Map(menuItems.map(m => [m.id, m]));
      const parentOf = (id) => {
        const it = byId.get(id);
        return (it?.parentId && it.type !== 'subitem') ? it.parentId : null;
      };
      // v5.7.22 — dayparts bucket on the VENUE's wall clock. Ranking from a
      // Back Office session in another timezone was shifting every sale into
      // the wrong daypart, and the wrong lists then shipped to every till.
      const venueTz = (await getLocationConfig(locId))?.timezone;
      const lists = rankQuickPicks(checks, { top: 24, parentOf, timezone: venueTz });
      const auto = { computed_at: new Date().toISOString(), days: RANK_DAYS, checks: checks.length, lists };
      // Success toast ONLY once the persist really landed — saveSmart already
      // toasted the failure (and showToast is single-slot: a success here would
      // overwrite the error and lie to the operator).
      const ok = await saveSmart(mode, auto);
      if (!ok) return;
      const total = DAYPARTS.reduce((s, d) => s + lists[d].length, 0);
      showToast(total
        ? `Ranked ${checks.length} checks from the last ${RANK_DAYS} days`
        : 'No sales history yet, pins will show until there is', 'success');
    } catch (e) {
      reportSave('quick screen', e);
      showToast('Could not rank sales, check connection', 'error');
    } finally { setRanking(false); }
  };

  const pickMode = (mode) => {
    if (mode === quickScreenMode) return;
    // Switching into a smart mode with stale/no rankings recomputes on the spot.
    const stale = !quickScreenAuto?.computed_at
      || (Date.now() - new Date(quickScreenAuto.computed_at).getTime()) > 24 * 3600e3;
    if (mode !== 'manual' && stale) recompute(mode);
    else saveSmart(mode);
  };

  const clearSlot = idx => {
    const next = [...slots]; next[idx] = null; save(next);
  };

  const addItem = async itemId => {
    if (slots.includes(itemId)) { showToast('Already on Quick Screen','warning'); return; }
    const next = [...slots];
    const firstEmpty = next.findIndex(s => !s);
    if (firstEmpty === -1) { showToast('Quick Screen is full, remove an item first','warning'); return; }
    next[firstEmpty] = itemId;
    // Toast only once the write has landed — save() toasts its own failure, and
    // showToast is single-slot, so a premature success would overwrite it.
    if (await save(next)) showToast('Added to Quick Screen','success');
  };

  const onSlotDrop = (e, idx) => {
    e.preventDefault();
    if (!dragSrc) { setOverSlot(null); return; }
    const next = [...slots];
    if (dragSrc.type === 'list') {
      if (next.includes(dragSrc.id)) { showToast('Already on Quick Screen','warning'); setDragSrc(null); setOverSlot(null); return; }
      next[idx] = dragSrc.id;
    } else if (dragSrc.type === 'slot') {
      const tmp = next[dragSrc.slotIdx]; next[dragSrc.slotIdx] = next[idx]; next[idx] = tmp;
    }
    save(next); setDragSrc(null); setOverSlot(null);
  };

  return (
    <div style={{ display:'flex', height:'100%', overflow:'hidden' }}>

      {/* ── Left: grid ───────────────────────────────────────────────── */}
      <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden', borderRight:'1px solid var(--bdr)' }}>
        <div style={{ padding:'12px 16px', borderBottom:'1px solid var(--bdr)', background:'var(--bg1)', flexShrink:0 }}>
          <div style={{ display:'flex', alignItems:'baseline', gap:10, marginBottom:2 }}>
            <span style={{ fontSize:15, fontWeight:800, color:'var(--t1)', display:'inline-flex', alignItems:'center', gap:6 }}><Icon name="bolt" size={16} />Quick Screen</span>
            <span style={{ fontSize:15, color:'var(--t4)' }}>{quickScreenIds.filter(Boolean).length}/{SLOTS} slots used</span>
          </div>
          <div style={{ fontSize:15, color:'var(--t3)' }}>Click an item to add it, or drag it onto a slot. Drag within the grid to reorder. ✕ to remove.</div>

          {/* v5.5.962 Smart Quick Screen — mode + best-seller rankings */}
          <div style={{ marginTop:10, display:'flex', alignItems:'center', gap:8, flexWrap:'wrap' }}>
            {[['manual','Manual','Only your pinned items'],
              ['hybrid','Hybrid','Your pins first, best sellers fill the empty slots'],
              ['auto','Auto','Best sellers for the current daypart']].map(([id,label,desc])=>(
              <button key={id} onClick={()=>pickMode(id)} title={desc}
                style={{ padding:'5px 12px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', fontSize:15, fontWeight:700,
                  background:quickScreenMode===id?'var(--acc-d)':'var(--bg3)',
                  border:`1.5px solid ${quickScreenMode===id?'var(--acc)':'var(--bdr)'}`,
                  color:quickScreenMode===id?'var(--acc)':'var(--t3)' }}>
                {label}
              </button>
            ))}
            <span style={{ fontSize:15, color:'var(--t4)' }}>
              {quickScreenMode==='manual' ? 'Pins only: exactly what you set below.'
               : quickScreenMode==='auto' ? 'Best sellers per daypart from real sales. Pins show only until sales data exists.'
               : 'Pins keep their slots; best sellers for the daypart fill the rest.'}
            </span>
          </div>

          {quickScreenMode!=='manual' && (
            <div style={{ marginTop:8, padding:'8px 10px', borderRadius:10, background:'var(--bg2)', border:'1px solid var(--bdr)' }}>
              <div style={{ display:'flex', alignItems:'center', gap:10, flexWrap:'wrap' }}>
                <span style={{ fontSize:15, color:'var(--t3)' }}>
                  {quickScreenAuto?.computed_at
                    ? `Ranked ${quickScreenAuto.checks ?? '?'} checks · last ${quickScreenAuto.days ?? RANK_DAYS} days · ${localeString(new Date(quickScreenAuto.computed_at),{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}`
                    : 'No sales ranking computed yet.'}
                </span>
                <button onClick={()=>recompute()} disabled={ranking}
                  style={{ padding:'4px 10px', borderRadius:7, cursor:ranking?'wait':'pointer', fontFamily:'inherit', fontSize:15, fontWeight:700,
                    background:'var(--bg3)', border:'1px solid var(--bdr2)', color:'var(--t2)' }}>
                  {ranking?'Ranking…':'↻ Refresh from sales'}
                </button>
              </div>
              {quickScreenAuto?.lists && (
                <div style={{ marginTop:6, display:'flex', gap:12, flexWrap:'wrap' }}>
                  {DAYPARTS.map(dp=>{
                    const names=(quickScreenAuto.lists[dp]||[]).slice(0,3)
                      .map(id=>{const it=menuItems.find(m=>m.id===id);return it?(it.menuName||it.name):null;})
                      .filter(Boolean);
                    return (
                      <span key={dp} style={{ fontSize:15, color:'var(--t4)' }}>
                        <span style={{ fontWeight:800, color:'var(--t3)', textTransform:'capitalize' }}>{dp}:</span>{' '}
                        {names.length?names.join(', '):'—'}
                      </span>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        <div style={{ flex:1, overflowY:'auto', padding:'16px' }}>
          <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill,minmax(155px,1fr))', gap:8 }}>
            {slots.map((itemId, idx) => {
              const item  = itemId ? menuItems.find(m => m.id === itemId) : null;
              const cat   = catFor(item);
              const color = cat?.color || 'var(--acc)';
              const isOver   = overSlot === idx;
              const isDrag   = dragSrc?.type==='slot' && dragSrc?.slotIdx===idx;
              const price    = item?.pricing?.base ?? item?.price ?? 0;
              const kids     = item ? menuItems.filter(c=>c.parentId===item.id&&!c.archived) : [];
              const fromP    = kids.length>0 ? Math.min(...kids.map(k=>k.pricing?.base??k.price??0)) : price;

              return (
                <div key={idx}
                  onDragOver={e=>{e.preventDefault();setOverSlot(idx);}}
                  onDragLeave={()=>setOverSlot(null)}
                  onDrop={e=>onSlotDrop(e,idx)}
                  style={{ minHeight:108, borderRadius:14,
                    border:`2px ${isOver?'solid':'dashed'} ${isOver?'var(--acc)':'var(--bdr)'}`,
                    background:isOver?'var(--acc-d)':item?'var(--bg2)':'var(--bg3)',
                    position:'relative', overflow:'hidden', opacity:isDrag?.3:1, transition:'all .1s',
                    cursor:item?'grab':'default',
                    ...(item?.image ? { backgroundImage:`url(${item.image})`, backgroundSize:'cover', backgroundPosition:'center' } : {}),
                  }}
                  draggable={!!item}
                  onDragStart={e=>{if(item){setDragSrc({type:'slot',id:itemId,slotIdx:idx});beginDrag(e,itemId);}}}
                  onDragEnd={()=>{setDragSrc(null);setOverSlot(null);}}>

                  {/* Dark overlay when image is set — same as POS */}
                  {item?.image && (
                    <div style={{ position:'absolute', inset:0, borderRadius:'inherit',
                      background:'linear-gradient(to top, rgba(0,0,0,.88) 0%, rgba(0,0,0,.55) 45%, rgba(0,0,0,.1) 100%)',
                      zIndex:0 }}/>
                  )}

                  {item ? (<>
                    {!item.image && <div style={{ position:'absolute',left:0,top:0,bottom:0,width:4,background:color,zIndex:1 }}/>}
                    <button onClick={()=>clearSlot(idx)} style={{ position:'absolute',top:4,right:4,minWidth:26,minHeight:26,borderRadius:5,border:'none',background:'rgba(0,0,0,.2)',color:'#fff',cursor:'pointer',fontSize:15,display:'flex',alignItems:'center',justifyContent:'center',zIndex:2 }}>×</button>
                    <div style={{ padding:'8px 8px 6px 12px', height:'100%', boxSizing:'border-box', display:'flex', flexDirection:'column', position:'relative', zIndex:1 }}>
                      {!item.image && <div style={{ fontSize:15, color:color, fontWeight:600, marginBottom:2, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{cat?.icon && <EmojiIcon value={cat.icon} fallback="utensils" size={10} style={{ display:'inline-block', verticalAlign:'-1px', marginRight:3 }} />}{cat?.label}</div>}
                      {item.image && <div style={{ flex:1 }}/>}
                      <div style={{ fontSize:15, fontWeight:700, color:item.image?'#fff':'var(--t1)', flex:item.image?0:1, overflow:'hidden',
                        textShadow:item.image?'0 1px 4px rgba(0,0,0,1)':'none' }}>{item.menuName||item.name}</div>
                      <div style={{ fontSize:15, fontWeight:800, fontFamily:'var(--font-mono)', marginTop:'auto',
                        color:item.image?'#fff':color, textShadow:item.image?'0 1px 6px rgba(0,0,0,1)':'none' }}>
                        {kids.length>0?`from ${money(fromP)}`:`${money(price)}`}
                      </div>
                    </div>
                  </>) : (
                    <div style={{ height:'100%',display:'flex',alignItems:'center',justifyContent:'center',flexDirection:'column',gap:3 }}>
                      <span style={{ fontSize:18,opacity:.15 }}>+</span>
                      <span style={{ fontSize:15,color:'var(--t4)' }}>{idx+1}</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div style={{ marginTop:14, display:'flex', gap:8 }}>
            {/* Same rule as addItem: toast only once the write has landed — save() toasts
                its own failure and showToast is single-slot, so a premature success lies. */}
            <button onClick={async()=>{ if (await save([])) showToast('Quick Screen cleared','info'); }}
              style={{ padding:'6px 14px',borderRadius:9,cursor:'pointer',fontFamily:'inherit',background:'var(--red-d)',border:'1px solid var(--red-b)',color:'var(--red)',fontSize:15,fontWeight:600 }}>Clear all</button>
            <button onClick={async()=>{ const ids=allItems.slice(0,SLOTS).map(i=>i.id); if (await save(ids)) showToast('Auto-filled','success'); }}
              style={{ padding:'6px 14px',borderRadius:9,cursor:'pointer',fontFamily:'inherit',background:'var(--bg3)',border:'1px solid var(--bdr2)',color:'var(--t2)',fontSize:15,fontWeight:600 }}>Auto-fill from menu</button>
          </div>
        </div>
      </div>

      {/* ── Right: item picker ───────────────────────────────────────── */}
      <div style={{ width:320, display:'flex', flexDirection:'column', overflow:'hidden', background:'var(--bg1)', flexShrink:0 }}>
        <div style={{ padding:'10px 12px', borderBottom:'1px solid var(--bdr)', flexShrink:0 }}>
          <div style={{ fontSize:15, fontWeight:700, color:'var(--t2)', marginBottom:8 }}>Add items →</div>
          <div style={{ position:'relative', marginBottom:7 }}>
            <span style={{ position:'absolute',left:8,top:'50%',transform:'translateY(-50%)',fontSize:15,color:'var(--t4)', display:'flex' }}><Icon name="search" size={13} /></span>
            <input style={{ ...inp, paddingLeft:26, fontSize:15 }} value={search} onChange={e=>setSearch(e.target.value)} placeholder="Search items…"/>
            {search && <button onClick={()=>setSearch('')} style={{ position:'absolute',right:7,top:'50%',transform:'translateY(-50%)',background:'none',border:'none',color:'var(--t4)',cursor:'pointer',fontSize:16 }}>×</button>}
          </div>
          <select value={catFilter} onChange={e=>setCatFilter(e.target.value)} style={{ ...inp, fontSize:15, cursor:'pointer' }}>
            <option value="">All categories</option>
            {roots.map(c=><option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </div>
        <div style={{ flex:1, overflowY:'auto' }}>
          {listItems.map(item => {
            const cat     = catFor(item);
            const color   = cat?.color || 'var(--acc)';
            const inScreen = quickScreenIds.includes(item.id);
            const price   = item.pricing?.base ?? item.price ?? 0;
            return (
              <div key={item.id}
                draggable={!inScreen}
                onDragStart={e=>{if(!inScreen){setDragSrc({type:'list',id:item.id});beginDrag(e,item.id);}}}
                onDragEnd={()=>setDragSrc(null)}
                onClick={()=>!inScreen && addItem(item.id)}
                style={{ display:'flex', alignItems:'center', gap:8, padding:'7px 12px',
                  borderBottom:'1px solid var(--bdr)',
                  background:inScreen?'var(--bg3)':dragSrc?.id===item.id?'var(--acc-d)':'var(--bg1)',
                  cursor:inScreen?'default':'pointer', opacity:inScreen?.6:1, transition:'background .1s' }}
                onMouseEnter={e=>{if(!inScreen)e.currentTarget.style.background='var(--bg3)';}}
                onMouseLeave={e=>{if(!inScreen)e.currentTarget.style.background='var(--bg1)';}}>
                <div style={{ width:3,height:32,borderRadius:2,background:color,flexShrink:0 }}/>
                <div style={{ flex:1,minWidth:0 }}>
                  <div style={{ fontSize:15,fontWeight:700,color:'var(--t1)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap' }}>{item.menuName||item.name}</div>
                  <div style={{ fontSize:15,color:'var(--t4)' }}>{cat?.icon && <EmojiIcon value={cat.icon} fallback="utensils" size={10} style={{ display:'inline-block', verticalAlign:'-1px', marginRight:3 }} />}{cat?.label} · {money(price)}</div>
                </div>
                {inScreen
                  ? <span style={{ fontSize:15,fontWeight:700,color:'var(--grn)',flexShrink:0 }}>✓</span>
                  : <span style={{ fontSize:17,color:'var(--acc)',flexShrink:0,fontWeight:300 }}>+</span>
                }
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
