import { useCompact } from '../lib/useCompact';
import { productImage } from '../lib/productImage';
import { createPortal } from 'react-dom';
import { useState, useMemo, useRef, useEffect } from 'react';
import DrawerCashModal from '../components/DrawerCashModal';
import POSLockOverlay from '../components/POSLockOverlay';
import PosWasteModal from '../components/PosWasteModal';
import { useStore } from '../store';
import { fetchMenuCategoryLinks } from '../lib/db';
import { buildScheduleCtx } from '../lib/locationTime';
import { resolveActiveMenu } from '../lib/menus/resolveActiveMenu';
import { variantFromPrice } from '../lib/menuPricing';
import { missingInstructionGroups } from '../lib/bookings/preorderChoices';
import { bookingCreditFor } from '../lib/bookings/bookingCredit';
import { linkedCategoryIdSet, categoryVisibleInMenu, allowedCategoryIds, itemInAllowedCats } from '../lib/menuMembership';
import { sortCategoriesForMenu, menuById } from '../lib/menuCategoryOrder';
import { supabase } from '../lib/supabase';
import { publishDisplay, getCustomerDisplayMode, displayUsesScreen, cacheCustomerDisplayMode, onCustomerPhone, publishLoyalty, onRedeemReward, isLoyaltyEnabled } from '../lib/customerDisplay';
import { displayLinesFor } from '../lib/displayLines';
import { captureLoyaltyByPhone, fetchCustomerByPhone } from '../lib/customerLookup';
import { CATEGORIES, MENU_ITEMS as SEED_MENU_ITEMS, ALLERGENS, QUICK_IDS, CAT_META } from '../data/seed';
import { daypartOfHour } from '../lib/quickRank';
import { taxCtxHasConfig } from '../lib/taxCompute';
import { creditDiscountsFromPayment, creditDiscounts, shownCheckDiscounts, linesAfterItemDiscounts } from '../lib/taxBasis';
import { useSegmentDiscount } from '../lib/useSegmentDiscount';   // 5.12.274: a segment's discount on the order screen
import GiftActivateModal from '../components/GiftActivateModal';
import { giftLinesOf, isGiftCardSaleLine, isNoDiscountLine, cleanGiftAmountMinor, GIFT_CARD_PRESETS_MINOR, giftAmountRuleWords } from '../lib/giftCardLine';
import { moneyMinor } from '../lib/currency';
import { receiptDiscountLines } from '../lib/receiptDiscountLines';
import { isQuoteOfOrder } from '../lib/orderPlacedFrom';   // v5.11.78 round 1: an order's fee is bound to that order
import { resolveQuickItems } from '../lib/quickRank';
import ProductModal, { AllergenModal } from '../components/ProductModal';
import InlineItemFlow from '../components/InlineItemFlow';
// 5.12.123: Combo products (lib/combo.js). A Combo with steps is built in its own flow, shows as one
// block in the order panel and moves as one.
import ComboFlow from '../components/ComboFlow';
import ComboOrderBlock from '../components/ComboOrderBlock';
import { comboHasSteps, comboSteps, comboUnsellable, comboIsFixed, comboMissing, startingPicks, orderBlocks, comboLinesOf, comboLinesTotal, isComboLine, isComboPick, unitsUsed, selfPickAllergens, entryAsIs } from '../lib/combo';
import { pickFlowSetup, stepForLine, comboPosContext } from '../lib/comboLines';
import { answersWithNote } from '../lib/optionAnswers';
import { isOptionOnlyItem, optionOnlyCategoryIds, resolveOptionItem } from '../lib/menuRules';
import { isSoldAs, notSoldAsWords, linesNotSoldAs, switchBlockedWords, soldAsKey, SOLD_AS_WORDS } from '../lib/soldAs';
import CheckoutModal from './CheckoutModal';
import CustomerModal from '../components/CustomerModal';
import LinkMemberModal from '../components/LinkMemberModal';
import { canOfferLink, displayProfileLooksBlank } from '../lib/customerLink';
import VoidModal from '../components/VoidModal';
import { canVoidOrder } from '../lib/voidRules';
import DiscountModal from '../components/DiscountModal';
import { ReceiptModal, ReprintModal } from '../components/ReceiptModal';
import { printService } from '../lib/printer';
import { checksForBusinessDay, businessDayRange, summariseShift } from '../lib/shiftReport';
import { businessDayOf } from '../../supabase/functions/_shared/businessDay.js';
import { isTrainingMode } from '../lib/trainingMode';
import CheckHistory from '../components/CheckHistory';
import DeliveriesPanel from '../components/DeliveriesPanel';
import ItemInfoModal from '../components/ItemInfoModal';
import OrderReviewModal from '../components/OrderReviewModal';
import OrderTypeModal from '../components/OrderTypeModal';
import AllergenCheckoutModal from '../components/AllergenCheckoutModal';
import TableActionsModal from '../components/TableActionsModal';
import Challenge21Modal from '../components/Challenge21Modal';
import AgeIdScanModal from '../components/AgeIdScanModal';
import { scanEverySale, isAlcoholItem } from '../lib/ageIdGate';
import OrderDetailsModal from '../components/OrderDetailsModal';   // 5 Nov 2026: one pop up (flag number, guests, order type, new customer)
import { needsOrderDetails, orderFlag, orderCovers, flagTableLabel, defaultOrderTypeFor } from '../lib/tillOrderType';
import { newCheckTarget } from '../lib/tableChecks';   // 24 Nov 2026: New check from the floor plan
// 30 Sep 2026 (Peter, Coffee Boy): one customer details setting for every till order type.
import { promptsOnTypeChange, sendsWithoutPrompt } from '../lib/customerDetailsRule';
import { money, getActiveCurrencyCode, currencySymbol } from '../lib/currency';
import { breakdownLabel, breakdownIsExclusive } from '../lib/receiptTax';   // v5.7.34: rate-null guards
import { Icon, EmojiIcon } from '../components/ServOSIcons';
import { stripEmoji } from '../lib/emojiIcons';
import { customerInitials, customerLabel } from '../lib/customerInitials';
import { stampSummary, stampChip } from '../lib/stampSummary';
import { announceOrderCustomer } from '../lib/orderCustomerLoyalty';
import { receiptRewardLines } from '../lib/loyaltyMultiRedeem';
import { setTillUiState, resetTillUiState } from '../lib/msm/msmTillWatch.js';
import { compareMenuItems } from '../lib/menuItemOrder.js';
// 17 Oct 2026 (v5.11.73, PR 295 follow up): VIP and Regular on the check header. Display only: it
// reads the guest's CRM record once (cached five minutes), renders nothing when there is nothing
// to say, and nothing at all if it ever fails (bookings/GuestTags.jsx, lib/bookings/tillGuestTags.js).
import { TillGuestTags } from './bookings/GuestTags.jsx';
import { showPhone } from '../lib/regionPack';   // 5.12.212: (801) 555-1234 at a US venue
import { activeOrderType, activeText, activeUsWords, activeWord } from '../lib/venueWords.js';   // 5.12.313: UK and US words
import { activeTaxText } from '../lib/taxWords.js';   // 5.12.313: UK and US words
import { localeString, localeTimeString, storedTime } from '../lib/venueDates.js';   // 5.12.313: the venue's way

const COURSE_COLORS = {
  0:{label:'Immediate',color:'#22d3ee',bg:'rgba(34,211,238,.1)'},
  1:{label:'Course 1', color:'#22c55e',bg:'rgba(34,197,94,.1)'},
  2:{label:'Course 2', color:'#3b82f6',bg:'rgba(59,130,246,.1)'},
  3:{label:'Course 3', color:'#e8a020',bg:'rgba(232,160,32,.1)'},
};

// v5.7.38: category names like "Burgers/Sandwiches" have no space, so at iPad
// widths the rail's emergency break-word snapped them one character after the
// slash ("Burgers/S andwiches"). A zero-width space after each "/" gives the
// browser a real word boundary there, so the line wraps cleanly after the
// slash and break-word only ever fires for a single word wider than the rail.
const slashBreak = (s) => String(s ?? '').replace(/\//g, '/\u200B');

export default function POSSurface() {
  const compact = useCompact();
  const {
    staff, allergens, toggleAllergen, clearAllergens,
    addItem, addCustomItem, addGiftCardLine, removeItem, updateItemQty, updateItemNote, configureLineOptions,
    addCombo, removeCombo, configureComboPick, duplicateCombo,
    updateItemSeat, updateItemCourse, setOrderNote,
    sendToKitchen, fireCourse, saveTableSession, toggleServiceCharge,
    reprintKitchenTickets,
    openCashDrawer,
    cashDrawers, myDrawer, needsCashIn,
    cashInDrawer, cashOutDrawer, computeExpectedCash, currentDrawerSession,
    loadCurrentDrawerSession, signOutAfterCashUp,
    getPOSItems, getPOSTotals, getPOSOrderNote, quoteDelivery,
    activeTableId, tables, clearTable, clearDraftItems, clearWalkIn, setActiveTableId, recordWalkInClosed,
    newCheckFor, startNewCheck, cancelNewCheck,   // 24 Nov 2026: an order being taken for a new check on a table
    orderType, setOrderType, customer, setCustomer, setAllergens, clearCustomer, setSessionCustomer,
    orderQueue, showToast,
    pendingItem, setPendingItem, clearPendingItem,
    eightySixIds, toggle86,
    dailyCounts, setDailyCount, clearDailyCount,
    setSurface,
    seatTableWithItems, mergeItemsToTable, splitTableCheck,
    voidItem, voidCheck,
    addCheckDiscount, removeCheckDiscount, addWalkInDiscount, removeWalkInDiscount,
    addItemDiscount, removeItemDiscount,
    deviceConfig,
    setDeviceConfig,
    walkInOrder, setWalkInOrderDetails,   // 5 Nov 2026: the pop up's answers live on the order (flag, guests, new customer)
    menuItems: storeMenuItems,
    instructionGroupDefs,
    menuCategories,
    quickScreenIds,
    quickScreenMode,
    quickScreenAuto,
    menus,
    showItemImages,
    defaultProductImage,
    takeawayCustomerDetails,
    location,
  } = useStore();

  // BUILD_TEST_1777051985417
  // v4.6.54: drawer workflow state (menu + cash actions + recent activity)
  const [showDrawerMenu, setShowDrawerMenu] = useState(false);
  const [showWaste, setShowWaste] = useState(false);
  const [showCashIn, setShowCashIn]         = useState(false);
  const [showCashOut, setShowCashOut]       = useState(false);
  // 28 Sep 2026 (Peter: "there is nowhere in the POS to actually print [the Z report] and it
  // doesn't print when closing the cash drawer"): X report on demand, Z report at cash up.
  const printShiftReportNow = async (kind, drawer = null) => {
    const st = useStore.getState();
    const cfg = st.locationConfig || {};
    const timezone = cfg.timezone || 'Europe/London';
    const dayStart = cfg.businessDayStart || '06:00';
    const now = Date.now();
    const checks = checksForBusinessDay(st.closedChecks, { now, timezone, dayStart });
    // 16 Oct 2026: the one sales rule (lib/shiftReport.js); the till's older checks carry the
    // refunds made today on earlier sales, which come off today as in Daily trading.
    const { sales, payments, sources } = summariseShift(checks, { range: businessDayRange({ now, timezone, dayStart }), refundRows: st.closedChecks, currency: cfg.currency });
    let printedAtText = '';
    try { printedAtText = localeString(new Date(now), { timeZone: timezone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }); } catch { /* optional */ }
    try {
      const res = await printService.printShiftReport({
        kind, venueName: cfg.name || st.locationProfile?.name || '', dayLabel: businessDayOf(now, timezone, dayStart) || '',
        printedAtText, printedBy: st.staff?.name || '', sales, payments, sources, drawer, currency: cfg.currency,
      });
      if (res && res.ok === false) st.showToast?.(`${kind} report did not print: ${res.error || 'no receipt printer'}`, 'error');
      else st.showToast?.(`${kind} report sent to the printer`, 'success');
    } catch (e) {
      st.showToast?.(`${kind} report did not print: ${e?.message || e}`, 'error');
    }
  };
  const [expectedForCashOut, setExpectedForCashOut] = useState(0);
  const [cashAction, setCashAction] = useState(null);
  // 5.12.197: the ID scan on every alcohol sale. One check per order: the order it passed for is
  // remembered here (a ref, so the tap that follows a pass sees it), and forgotten when the order
  // empties or another table opens.
  const [idGate, setIdGate] = useState(null);          // { item } waiting on the ID check
  const idOkFor = useRef(null);
  const idPrevLen = useRef(0);
  const [cashActionAmount, setCashActionAmount] = useState('');
  const [cashActionReason, setCashActionReason] = useState('');
  useEffect(() => {
    if (typeof loadCurrentDrawerSession === 'function') loadCurrentDrawerSession();
    // v5.5.890: the old v4.6.52 15s "_lockPoll" here did the SAME work as the poll below,
    // and its cleanup lived on window.__rposLockPollClean which nothing ever called — so it
    // LEAKED a permanent 15s DB poll on every POS mount (stacking on each surface switch).
    // That leak is what actually generated the 394k cash_drawers calls in pg_stat_statements.
    // Deleted; the interval below is the one poll.
    // v4.6.49: periodic poll of cashDrawers + drawer session. Catches remote
    // changes from the back office (manager cashes up / cashes in a drawer)
    // without needing to refresh the POS. v5.5.889: 15s → 60s.
    const _poll = setInterval(async () => {
      try {
        if (typeof useStore.getState().loadCashDrawers === 'function') await useStore.getState().loadCashDrawers();
        if (typeof loadCurrentDrawerSession === 'function') await loadCurrentDrawerSession();
      } catch {}
    }, 60000);
    return () => clearInterval(_poll);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const _myDrw = typeof myDrawer === 'function' ? myDrawer() : null;
  const _needsCashIn = typeof needsCashIn === 'function' ? needsCashIn() : false;
  const _canCashup = Array.isArray(staff?.permissions) && staff.permissions.includes('cashup');

  // v5.5.882: when the allergen filter changes AND a customer is attached AND the filter differs
  // from the customer's stored allergens, AUTO-SAVE to the customer profile (debounced so rapid
  // toggling settles into one write). This used to "prompt to save" via a showToast action button —
  // but showToast only takes (msg, type), so the button was silently discarded and the save was
  // UNREACHABLE (the feature never worked). Auto-save matches the intended behaviour: attach a
  // customer, record their allergens, the profile remembers. Clearing the filter to empty never
  // auto-removes stored allergens (safety: removal is a deliberate act, done in BO → Customers).
  const _lastAllergenSaveRef = useRef('');
  useEffect(() => {
    if (!customer?.phone) return;
    if (!Array.isArray(allergens) || allergens.length === 0) return;
    const filterKey = [...allergens].sort().join(',');
    const storedKey = (customer.allergens || []).slice().sort().join(',');
    if (filterKey === storedKey) return;                        // already matches
    if (_lastAllergenSaveRef.current === filterKey) return;     // already saved this exact set
    const timer = setTimeout(async () => {
      const st = useStore.getState();
      const list = st.allergens || [];
      if (!list.length) return;
      const savedKey = [...list].sort().join(',');
      const updatedId = await st.saveAllergensToCustomer(customer);
      if (updatedId) {
        _lastAllergenSaveRef.current = savedKey;
        const updatedCustomer = { ...customer, allergens: [...list] };
        setCustomer(updatedCustomer);
        // Persist to the current table session too, so re-seating carries them. (The old code
        // passed a session object into saveTableSession's COVERS slot — setSessionCustomer is
        // the real session.customer writer.)
        const tblId = st.activeTableId;
        if (tblId && (st.tables || []).find(x => x.id === tblId)?.session) {
          st.setSessionCustomer(tblId, updatedCustomer);
        }
        const labels = list.map(a => (ALLERGENS.find(x => x.id === a)?.label || a)).join(', ');
        st.showToast(`${labels} saved to ${customer.name}'s profile`, 'success');
      }
    }, 1200);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allergens, customer?.phone]);

  // v4.6.65: hydrate `customer` state from the active table's session so the
  // attached customer chip + Edit/Remove pills show up when staff returns to a table.
  useEffect(() => {
    if (!activeTableId) return;
    const t = tables.find(x => x.id === activeTableId);
    const sessionCust = t?.session?.customer;
    // 30 Sep 2026: a guest attached on a name alone (the customer details setting now covers dine
    // in, lib/customerDetailsRule.js) has no phone, so the match is name and phone together. It
    // used to want a phone, which would have left that guest off the chip and offered Add customer.
    const sameGuest = (a, b) => !!a && !!b && String(a.phone || '') === String(b.phone || '') && String(a.name || '') === String(b.name || '');
    if (sessionCust && (sessionCust.phone || sessionCust.name) && !sameGuest(customer, sessionCust)) {
      setCustomer(sessionCust);
      // v4.4.9: auto-apply guest's saved allergen filters when re-entering their table
      if (Array.isArray(sessionCust.allergens)) setAllergens(sessionCust.allergens);
    } else if (!sessionCust && customer && orderType === 'dine-in') {
      // Table switched and the new table has no attached customer
      setCustomer(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTableId, tables]);

  // v5.9.79: take the customer off THIS order (the wrong person was attached). A table order
  // forgets the guest as well, or re-entering the table would put them straight back; the
  // allergen filter that came with the profile goes with them. The customer record itself stays.
  const removeCustomer = () => {
    if (orderType === 'dine-in' && activeTableId) setSessionCustomer(activeTableId, null);
    if (Array.isArray(customer?.allergens) && customer.allergens.length) setAllergens([]);
    clearCustomer();
    showToast?.('Customer removed from this order', 'info');
  };

  // 27 Sep 2026 (Peter: "if a customer adds their number and then a staff member can link that to
  // a profile that currently has no number"): LinkMemberModal linked the order's number to a
  // member. The order takes the member's name, allergy list and stamps (the chip shows "2/9"), a
  // table keeps the guest, and the customer display greets the member with their stamps.
  const applyMemberLink = (res, linkedFrom) => {
    setLinkMemberFor(null);
    if (!res?.ok) return;
    showToast?.(res.toast, 'success');
    const st = useStore.getState();
    const cur = st.customer;
    // The order moved on while it linked (customer removed or changed): the link stands (payment
    // finds the member by the phone, which is theirs now), but this order is not rewritten.
    if (!res.customer || !cur || String(cur.phone ?? '') !== String(linkedFrom?.phone ?? '')) return;
    setCustomer(res.customer);
    const tblId = st.activeTableId;
    if (tblId && (st.tables || []).find(x => x.id === tblId)?.session) st.setSessionCustomer(tblId, res.customer);
    if (res.loyalty && displayUsesScreen()) { try { publishLoyalty(res.loyalty); } catch { /* the display is best effort */ } }
  };

  // 28 Sep 2026 (Peter, Coffee Boy Leeds: "If you search for the customer and add them to the order,
  // it doesn't show up on the customer display"): the display's member panel follows only the till's
  // loyalty broadcast, which the display join and Link to existing member send and the customer form
  // never did. The form's customer is now looked up like the display join looks one up (read only,
  // nobody is created here: payment does that); the display greets them with their stamps and the
  // chip shows them. Nothing changes when the order moved on meanwhile (lib/orderCustomerLoyalty.js).
  const announceFormCustomer = (c) => announceOrderCustomer({
    customer: c,
    displayOn: displayUsesScreen(),
    lookup: fetchCustomerByPhone,
    current: () => useStore.getState().customer,
    apply: (next) => {
      setCustomer(next);
      const st = useStore.getState();
      const tblId = st.activeTableId;
      if (tblId && (st.tables || []).find(x => x.id === tblId)?.session?.customer) st.setSessionCustomer(tblId, next);
    },
    publish: publishLoyalty,
  }).catch(() => { /* never throws; belt and braces */ });

  // v4.7.6: load menu_category_links on mount — a menu owns a category via the
  // category's PRIMARY menuId OR a menu_category_links row ("assign categories
  // to a menu" in Menu Manager writes links, not menuId). v5.6.97: moved ABOVE
  // the resolver because the resolver must see linked categories too.
  // v5.7.18 - the store's links (SyncBridge boot + App self-heal) are the
  // truth; the local fetch is only a backstop seed and now RE-RUNS when the
  // location id resolves (the old one-shot with [] deps raced boot, stored []
  // forever, and every links-only timed menu silently lost the resolver).
  const _storeLinks = useStore(s => s.categoryLinks);
  const _locIdForLinks = useStore(s => s.location?.id);
  const [_localLinks, _setLocalLinks] = useState([]);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const { data } = await fetchMenuCategoryLinks();
        if (alive) _setLocalLinks(data || []);
      } catch (e) {
        console.warn('[POSSurface] fetchMenuCategoryLinks failed:', e?.message || e);
      }
    })();
    return () => { alive = false; };
  }, [_locIdForLinks]);
  const _categoryLinks = (_storeLinks && _storeLinks.length) ? _storeLinks : _localLinks;

  // v4.6.5: Active menu resolver — picks the right menu based on schedule, priority, device profile.
  // Recomputes every minute via clockTick so menus auto-switch at schedule boundaries.
  const [_clockTick, _setClockTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => _setClockTick(x => x + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  // v5.7.20 - the VENUE's clock decides menu schedules, never the device's.
  // Live 20 Aug: a till whose OS sat on US Pacific time (10:06) evaluated a
  // UK venue's 4-7pm window as "not yet" all evening and fell to the default
  // menu on every test. Every till at a venue must flip at the same venue
  // wall-clock moment regardless of its own OS timezone.
  const _venueTz = useStore(s => s.locationConfig?.timezone) || 'Europe/London';
  // The chain itself now lives in src/lib/menus/resolveActiveMenu.js (ONE
  // resolver shared with the kiosk, the phone and the online storefront). The
  // behaviour here is unchanged: live menus, skip empty menus (links count,
  // v5.6.97), pinned on schedule, pinned off schedule falls to the default
  // (v5.7.10), highest priority with the default breaking ties (v5.7.12),
  // default, highest priority non empty, null. _clockTick stays in the deps so
  // the venue clock is re-read every minute.
  const deviceMenuId = useMemo(() => resolveActiveMenu({
    menus,
    categories: menuCategories,
    links: _categoryLinks,
    pinnedMenuId: deviceConfig?.menuId,
    timezone: _venueTz,
  }), [menus, deviceConfig?.menuId, menuCategories, _categoryLinks, _clockTick, _venueTz]);

  // v4.7.7: mirror the resolved deviceMenuId into the store's activeMenuId so internal
  // getItemPrice calls (addItem fallback, setOrderType reprice) pick up per-menu pricing
  // tiers. Other surfaces (kiosk, online, mobile) will set this from their own resolvers.
  const _setActiveMenuId = useStore(s => s.setActiveMenuId);
  useEffect(() => {
    if (_setActiveMenuId) _setActiveMenuId(deviceMenuId);
  }, [deviceMenuId, _setActiveMenuId]);
  // Use store's editable menu — prefer menuName for display, fall back to name
  // IMPORTANT: useMemo keeps object references stable so modalItem doesn't change
  // identity on re-renders (which would remount ProductModal and reset selections state)
  const rawItems = storeMenuItems || SEED_MENU_ITEMS;
  const { getItemPrice } = useStore.getState();
  const MENU_ITEMS = useMemo(() => rawItems
    .filter(i => !isOptionOnlyItem(i)) // lib/menuRules.js rule 1: option only sub items are never products
    .map(i => ({
      ...i,
      name: i.menuName || i.name,
      price: getItemPrice ? getItemPrice(i, orderType, deviceMenuId) : (i.pricing?.base ?? i.price ?? 0),
      // v5.5.892: deviceMenuId was MISSING from the deps — switching the device's menu (or a
      // per-menu tier resolving to a different menu) kept STALE PRICES until an unrelated
      // rerender happened to rebuild the memo. Pricing correctness bug, not just perf.
    })), [rawItems, orderType, deviceMenuId, getItemPrice]);

  // v5.5.890: index lookups the product grid used to do INLINE per tile per render —
  // menuCategories.find + MENU_ITEMS.filter were O(tiles × menu size) on every keystroke
  // and every store write, the prime tap/type-lag suspect on Sunmi WebViews. Display-only.
  const catById = useMemo(() => new Map((menuCategories || []).map(c => [c.id, c])), [menuCategories]);
  const childrenByParent = useMemo(() => {
    const m = new Map();
    for (const it of MENU_ITEMS) {
      if (!it.parentId || it.archived) continue;
      const arr = m.get(it.parentId);
      if (arr) arr.push(it); else m.set(it.parentId, [it]);
    }
    return m;
  }, [MENU_ITEMS]);
  // v5.5.890: per-category eligible-item counts in ONE pass — the category rail used to run a
  // full MENU_ITEMS.filter per category per render. Same predicate as before; sub-category
  // counts roll up via the subIds sum at the call site.
  const directCountByCat = useMemo(() => {
    const m = new Map();
    for (const i of MENU_ITEMS) {
      if (i.archived || i.parentId || isOptionOnlyItem(i)) continue;
      m.set(i.cat, (m.get(i.cat) || 0) + 1);
    }
    return m;
  }, [MENU_ITEMS]);

  // Order types this terminal is allowed to show (from device profile)
  const allowedOrderTypes = deviceConfig?.enabledOrderTypes || ['dine-in', 'takeaway', 'collection'];
  // 30 Sep 2026 (Peter, TEst 1 at Provo: "still starting on dine in no matter what I did"): whenever
  // this screen shows with nothing rung up, it starts on the profile's default order type
  // (lib/tillOrderType.js defaultOrderTypeFor). The store applies the same rule on boot, on a
  // profile push and after every order; this is the belt and braces for any path that lands
  // here without one of those (a held order handed back, a surface switch, a cache written by
  // an older build). Never while a table is open or the cart has items.
  useEffect(() => {
    // 24 Nov 2026: nor while an order is being taken for a new check on a table (it is dine in).
    if (activeTableId || newCheckFor || walkInOrder?.items?.length) return;
    const start = defaultOrderTypeFor(deviceConfig);
    if (start !== orderType) setOrderType(start);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceConfig?.defaultOrderType, deviceConfig?.enabledOrderTypes, activeTableId, walkInOrder?.items?.length, !!newCheckFor]);

  // Set of category ids linked to the active deviceMenuId via menu_category_links.
  // Used to extend the cat-strip filter so cats appear in linked menus too.
  // (_categoryLinks itself is fetched above, before the menu resolver.)
  const _linkedCatIdsForDeviceMenu = useMemo(
    () => linkedCategoryIdSet(_categoryLinks, deviceMenuId),
    [_categoryLinks, deviceMenuId]);
  // v5.6.97: every grid path (category items, quick screen, search) filters items
  // through this set — same mechanism BarSurface uses. null = no restriction.
  const allowedCatIds = useMemo(
    () => allowedCategoryIds(menuCategories, deviceMenuId, _categoryLinks),
    [menuCategories, deviceMenuId, _categoryLinks]);
  // Drive thru (16 Sep 2026) shows only when the device profile ticks it, like every type here.
  // 5.12.313: the venue's country is read once for the whole screen, never per button.
  const usVenue = activeUsWords();
  const ALL_ORDER_TYPES = [['dine-in','dinein','Dine in'],['takeaway','takeaway',usVenue ? 'To go' : 'Takeaway'],['collection','collect',usVenue ? 'Pickup' : 'Collect'],['drive-thru','drivethru','Drive thru']];
  const notForWord = activeWord(SOLD_AS_WORDS[soldAsKey(orderType)] || 'this order');   // the greyed tiles
  const visibleOrderTypes = ALL_ORDER_TYPES.filter(([t]) => allowedOrderTypes.includes(t));
  // The order header, reprint title and send toast print the raw key ('takeaway'), which
  // reads fine until a key carries a hyphen. Only drive thru is mapped so no other venue
  // sees a change.
  const ORDER_TYPE_LABEL = { 'drive-thru': 'Drive thru' };
  const orderTypeLabel = usVenue ? activeOrderType(orderType) : ORDER_TYPE_LABEL[orderType] || orderType;

  const [cat, setCat]             = useState('quick');
  const [subCat, setSubCat]       = useState(null);
  const [expandedCats, setExpandedCats] = useState(new Set());
  const [namesOnly, setNamesOnly] = useState(false);
  const [modalItem, setModalItem] = useState(null);
  // v5.7.27: an existing pre-order line being reconfigured via InlineItemFlow
  // (edit mode) — { uid, menuItem, basePrice, qty }. Mutually exclusive with
  // modalItem (the add flow); both render in the same right-panel slot.
  const [editLine, setEditLine] = useState(null);
  // 5.12.123: the Combo being built in the centre panel (ComboFlow), and the pick of a Combo
  // already on the order whose own options are open ({ uid }). Both belong to one order, so
  // neither survives a table switch.
  const [comboItem, setComboItem] = useState(null);
  const [editPick, setEditPick] = useState(null);
  // The edit targets one line uid on one table — never let it survive a table
  // switch (confirming would silently no-op against the wrong session).
  useEffect(() => { setEditLine(null); setComboItem(null); setEditPick(null); }, [activeTableId]);
  const [showCheckout, setShowCheckout] = useState(false);
  // 30 Sep 2026 / 5 Nov 2026: 'send' | 'pay' while the Order details pop up is up, so it knows what to do next.
  const [detailsFor, setDetailsFor] = useState(null);
  const [search, setSearch]       = useState('');
  const [showAllergens, setShowAllergens] = useState(false);
  const [showCustom, setShowCustom] = useState(false);
  const [customName, setCustomName] = useState('');
  const [customPrice, setCustomPrice] = useState('');
  const [customNote, setCustomNote] = useState('');
  // 29 Oct 2026 (v5.11.118, Drop C): sell a gift card. The amount picker, then after pay the
  // activation steps (one per card) on the closed check.
  const [showGift, setShowGift] = useState(false);
  // v5.11.120: the left bar's Gift item asks for the picker through the store (the bar is outside this surface).
  const giftSaleRequest = useStore(st => st.giftSaleRequest);
  useEffect(() => { if (giftSaleRequest) { setGiftAmount(''); setShowGift(true); } }, [giftSaleRequest]);
  const [giftAmount, setGiftAmount] = useState('');
  const [giftActivate, setGiftActivate] = useState(null);   // { closedCheckId, checkRef, items, server }
  const [showCustomerModal, setShowCustomerModal] = useState(false);
  // 27 Sep 2026: the order's customer "Link to existing member" is open for (LinkMemberModal)
  const [linkMemberFor, setLinkMemberFor] = useState(null);
  const [pendingOrderType, setPendingOrderType] = useState(null);
  const [rightTab, setRightTab] = useState('menu');  // 'menu' | 'orders'
  // 30 Sep 2026: "Open R5737" on the checkout's possible repeat warning lands on History
  // (CheckHistory reads the same focus, searches the ref and clears it).
  const _checkHistoryFocus = useStore(s => s.checkHistoryFocus);
  useEffect(() => { if (_checkHistoryFocus?.ref) setRightTab('history'); }, [_checkHistoryFocus]);
  const [voidTarget, setVoidTarget]   = useState(null);
  const [showDiscount, setShowDiscount] = useState(false);
  const [showReceipt, setShowReceipt]   = useState(false);
  const [showReprint, setShowReprint]   = useState(false);
  const [infoItem, setInfoItem]         = useState(null);  // long-press item info
  const [showReview, setShowReview]     = useState(false);
  const [showSendModal, setShowSendModal] = useState(false);
  const [showAllergenGate, setShowAllergenGate] = useState(false);
  const [showTableActions, setShowTableActions] = useState(false);
  const [lastAddedUid, setLastAddedUid] = useState(null);
  const longPressTimer = useRef(null);
  // v5.5.791: order panel follows adds — when a line is appended (or an existing
  // line's qty goes up) the items list scrolls it into view and flashes it.
  // Diffed against the previous uid→qty map so unrelated re-renders never
  // re-trigger; the baseline resets when switching table / walk-in context.
  const orderListRef = useRef(null);
  const prevOrderLinesRef = useRef(null);   // Map<uid, qty> | null
  const prevOrderKeyRef = useRef(null);     // activeTableId | 'walkin'
  const lineFlashTimerRef = useRef(null);
  const [flashLineUid, setFlashLineUid] = useState(null);

  const activeTable = activeTableId ? tables.find(t=>t.id===activeTableId) : null;
  const session = activeTable?.session;
  const items = getPOSItems();
  // 17 Oct 2026 (Multi site menu): a head office menu update waits until this till is idle (no
  // lines, no payment screen, nothing open). Only lib/msm/msmTillWatch.js reads this; an ordinary
  // Push to POS is not affected.
  const _tillModalOpen = !!(modalItem || editLine || comboItem || editPick || detailsFor || showAllergens || showCustom || showGift || giftActivate || showCustomerModal
    || linkMemberFor || pendingOrderType || voidTarget || showDiscount || showReceipt || showReprint || infoItem
    || showReview || showSendModal || showAllergenGate || showTableActions);
  useEffect(() => {
    setTillUiState({ paymentInProgress: showCheckout, modalOpen: _tillModalOpen, orderLines: items.length });
  }, [showCheckout, _tillModalOpen, items.length]);
  useEffect(() => {
    if (idPrevLen.current > 0 && items.length === 0) idOkFor.current = null;
    idPrevLen.current = items.length;
  }, [items.length]);
  useEffect(() => { idOkFor.current = null; }, [activeTableId]);
  useEffect(() => () => resetTillUiState(), []);
  // v5.5.890: footer tax breakdown was an un-memoized IIFE in the totals JSX — recomputed the
  // whole tax engine on every render (every keystroke / store write). Same memo pattern as
  // CheckoutModal. Display-only.
  // v5.7.34: through the unified seam — legacy-equivalent venues get
  // calculateOrderTax byte-identical, profile venues get the cascade.
  // v5.9.12: the footer shows the BILL's own tax (getPOSTotals: discounts,
  // service and delivery in the basis), so it can never disagree with the total.
  // taxCtx stays subscribed so a tax setup change re-renders the till.
  const taxCtx = useStore(s => s.getTaxContext());
  const { subtotal, service, total, itemCount, checkDiscount, discountedSub, serviceChargeWaived, serviceChargeApplicable, autoDiscounts = [], deliveryFee = 0, deliveryQuote = null, tax: plainBillTax = null } = getPOSTotals();
  // 5.12.274 (Peter, 10 Dec 2026: "the discount needs to add during the order placing process not
  // at the end ... like all other discounts"): a segment's automatic discount shows on the order as
  // soon as its customer is on it (lib/useSegmentDiscount.js). Display only, like the booking credit
  // below: `total` stays the bill before it, because the payment screen applies and redeems it.
  // segTotals is the same bill with the discount in the taxed amount (what the payment screen charges).
  const placedPromoOnOrder = !activeTableId && !!walkInOrder?.placedPromo;
  const segPromo = useSegmentDiscount({ customer, items, discountedSub, subtotal, deliveryFee, off: isTrainingMode() || placedPromoOnOrder });
  const segAmount = segPromo ? Math.min(Number(segPromo.amount) || 0, Math.max(0, Number(discountedSub) || 0) + (Number(deliveryFee) || 0)) : 0;
  const segTotals = segAmount > 0 ? getPOSTotals({ creditDiscounts: creditDiscounts({ promo: segAmount }) }) : null;
  const billTax = segTotals ? (segTotals.tax ?? plainBillTax) : plainBillTax;
  const dueTotal = segTotals ? Math.max(0, +((Number(segTotals.total) || 0) - segAmount).toFixed(2)) : total;
  // 16 Oct 2026 (bookings audit item 2, Peter): a seated booking's prepay or deposit is a PAYMENT
  // from seating, shown as a line under the total with the balance to pay. Display only: checkout
  // still applies it as the booking_prepaid / booking_deposit tender (lib/bookings/bookingCredit.js).
  const bookingCredit = bookingCreditFor(activeTableId ? session : null, dueTotal);
  const footerTaxBreakdown = items.length ? billTax : null;
  // v5.5.646: auto-fetch an Uber Direct delivery quote when a delivery order has an
  // address + items, so the surcharge is on the bill BEFORE checkout. Debounced; the
  // resolved quote lands on store.deliveryQuote and getPOSTotals folds it into total.
  const _addrKey = orderType === 'delivery' ? JSON.stringify(customer?.address || null) : '';
  useEffect(() => {
    if (orderType !== 'delivery' || !customer?.address || items.length === 0) return;
    // v5.5.854: never quote OUR courier for a channel order loaded for payment — the
    // channel (Deliveroo/UberEats) delivers it. The quote was failing on the channel's
    // address ("Delivery unavailable — out of range") and its gate blocked payment.
    if (useStore.getState().walkInOrder?._channelRef) return;
    // 19 Oct 2026 (v5.11.78): nor for an order that carries the fee its customer agreed (a catering
    // pay later order paid here, lib/orderPlacedFrom.js): that fee is charged, never a new quote.
    // Round 1 fix: only while THAT order is on the till (isQuoteOfOrder); any other order quotes afresh.
    if (isQuoteOfOrder(useStore.getState().deliveryQuote, useStore.getState().walkInOrder)) return;
    const t = setTimeout(() => { quoteDelivery?.(); }, 450);
    return () => clearTimeout(t);
  }, [orderType, _addrKey, subtotal, items.length]);
  // Manual portion of the check discount = total check discount minus the auto-discount savings,
  // so we can show each auto-promo on its own line and the staff discount (if any) separately.
  const autoDiscountTotal = autoDiscounts.reduce((s, d) => s + (d.value || 0), 0);
  const manualCheckDiscount = Math.max(0, checkDiscount - autoDiscountTotal);
  const orderNote = getPOSOrderNote();

  // v5.5.791: detect a just-added line (new uid) or a qty bump on an existing
  // line, then scroll it into view in the order panel + flash it. Covers every
  // add path (quick tap, product modal, inline flow, custom item) because it
  // diffs the items list itself rather than hooking each caller.
  useEffect(() => {
    const key = activeTableId || 'walkin';
    const prev = prevOrderLinesRef.current;
    const sameOrder = prevOrderKeyRef.current === key && prev !== null;
    const next = new Map(items.map(i => [i.uid, i.qty || 0]));
    prevOrderKeyRef.current = key;
    prevOrderLinesRef.current = next;
    if (!sameOrder) return;                       // first render / switched order — baseline only
    let target = null;
    for (const it of items) {
      if (!prev.has(it.uid)) target = it.uid;                      // new line appended
      else if ((it.qty || 0) > prev.get(it.uid)) target = it.uid;  // qty increased on an existing line
    }
    if (!target) return;
    setFlashLineUid(target);
    clearTimeout(lineFlashTimerRef.current);
    lineFlashTimerRef.current = setTimeout(() => setFlashLineUid(null), 1000);
    // Effects run after the DOM commit, so the new line already exists — scroll
    // it into view directly (no rAF: it never fires on hidden/background tabs,
    // where smooth scrolling also stalls — jump instantly there instead).
    try {
      orderListRef.current?.querySelector(`[data-line-uid="${CSS.escape(target)}"]`)
        ?.scrollIntoView({ behavior: document.hidden ? 'auto' : 'smooth', block: 'nearest' });
    } catch { /* noop */ }
  }, [items, activeTableId]);

  // v5.5.346: cache this terminal's customer-display destination (off|reader|screen|auto) on boot.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const dev = JSON.parse(localStorage.getItem('rpos-device') || 'null');
        if (dev?.profileId && supabase) {
          const { data } = await supabase
            .from('device_profiles').select('customer_display_mode').eq('id', dev.profileId).maybeSingle();
          if (!cancelled) cacheCustomerDisplayMode(data?.customer_display_mode || 'auto');
        }
      } catch {}
    })();
    return () => { cancelled = true; };
  }, []);

  // v5.5.171: live cart push to the dedicated customer display. As items are
  // added/removed/modified — the customer-facing screen updates in real time.
  // v5.5.175: track previous item count so we only push "Welcome" when
  // going from a non-empty cart back to empty (post-transaction). On a
  // fresh POS mount with no cart the display keeps its prior state.
  const _prevItemCountRef = useRef(0);
  const _loyaltyEnabledRef = useRef(null); // v5.5.369: broadcast to the customer display so its keypad shows reliably; null = not yet resolved (v5.7.70 — never broadcast a guess)
  useEffect(() => {
    // v5.11.88 (21 Oct 2026): a line's price already includes its paid options (lib/displayLines.js),
    // so the display lines no longer add the option prices on again.
    const displayItems = displayLinesFor(items);
    const mode = getCustomerDisplayMode();
    const prevCount = _prevItemCountRef.current;
    _prevItemCountRef.current = displayItems.length;

    if (displayItems.length === 0) {
      // Only reset the display if we previously HAD a cart — avoids stomping the
      // idle screen on every fresh POS load with no active check.
      if (prevCount > 0) {
        if (displayUsesScreen(mode)) publishDisplay({ items: [], total: 0, state: 'idle', currency: getActiveCurrencyCode() });
      }
    } else {
      if (displayUsesScreen(mode)) publishDisplay({ items: displayItems, total: dueTotal || 0, state: 'active', currency: getActiveCurrencyCode(), ...(typeof _loyaltyEnabledRef.current === 'boolean' ? { loyaltyEnabled: _loyaltyEnabledRef.current } : {}) });
    }
  }, [items, dueTotal]);

  // v5.5.348: customer typed their phone on the dedicated display → capture for
  // loyalty. Look up / enrol by phone, attach to the order, reply to the display.
  useEffect(() => {
    if (!displayUsesScreen()) return;
    // POS resolves loyalty-enabled (it has reliable auth + locationId) and
    // broadcasts it so the rear screen's keypad gate is dependable. null means
    // "could not ask" (token race at mount, endpoint blip) — retry until we get
    // a real answer; until then the broadcasts omit the flag entirely so the
    // display's own knowledge stands (v5.7.70 — a guessed false hid the keypad).
    let loyaltyProbeStopped = false;
    const resolveLoyalty = (attempt = 0) => {
      isLoyaltyEnabled().then(v => {
        if (loyaltyProbeStopped) return;
        if (typeof v === 'boolean') _loyaltyEnabledRef.current = v;
        else if (attempt < 8) setTimeout(() => resolveLoyalty(attempt + 1), 4000);
      }).catch(() => {
        if (!loyaltyProbeStopped && attempt < 8) setTimeout(() => resolveLoyalty(attempt + 1), 4000);
      });
    };
    resolveLoyalty();
    const unsubPhone = onCustomerPhone(async (phone) => {
      if (!phone) return;
      try {
        const dev = JSON.parse(localStorage.getItem('rpos-device') || 'null');
        const res = await captureLoyaltyByPhone(phone, dev?.locationId, dev?.orgId);
        if (res?.ok) {
          const cur = useStore.getState().customer || {};
          // v5.9.88: a new number has no name yet; never store undefined (the chip crashed on it).
          // v5.9.89: stamps travel with the customer (the till chip shows "2/9") and to the display.
          const stamps = res.stampsEnabled === false ? [] : stampSummary(res.stampCards);
          // 27 Sep 2026: blankProfile tells the chip the number is on an EMPTY profile, so it offers
          // "Link to existing member" even when staff typed a name for the order (name only form).
          // memberLinked goes: a new number is a new customer until staff link it again.
          const next = { ...cur, phone, name: res.name || cur.name || '', stampSummary: stamps, blankProfile: displayProfileLooksBlank(res) };
          delete next.memberLinked;
          setCustomer(next);
          publishLoyalty({ known: res.known, name: res.name, points: res.points, rewards: res.rewards || [], customerId: res.customerId, smsSent: res.smsSent, stamps, pointsEnabled: res.pointsEnabled !== false, stampsEnabled: res.stampsEnabled !== false });
        } else {
          // 27 Sep 2026: a number that is not a UK mobile says "Please check your number" on the display.
          publishLoyalty(res?.code === 'bad_number' ? { error: true, badNumber: true } : { error: true });
        }
      } catch { publishLoyalty({ error: true }); }
    });
    // Customer tapped a reward on the display → stage it (applied at checkout).
    const unsubRedeem = onRedeemReward((reward) => {
      if (!reward) return;
      try {
        useStore.getState().setPendingLoyaltyReward(reward);
        publishLoyalty({ rewardSelected: reward.label || reward.reward_name || reward.name || 'Reward' });
      } catch { /* noop */ }
    });
    return () => { loyaltyProbeStopped = true; unsubPhone(); unsubRedeem(); };
  }, []);

  const firedCourses = session?.firedCourses || [];
  // v4.5.1: course management is gated per device profile. Hides per-course header (Fire button)
  // and the standalone Fire-course banner. Item.course data is preserved internally.
  const hideCourses = (deviceConfig?.hiddenFeatures || []).includes('courses');
  // 5 Nov 2026: a walk in order's covers are the guests typed on the Order details pop up (dine in only).
  const covers = session?.covers || orderCovers(walkInOrder, orderType) || 2;
  const hasSent = !!session?.sentAt;
  // 30 Sep 2026 (Peter, Coffee Boy: "Can't void anything other than table orders"): the Void
  // button follows the ORDER, table or walk in: it shows once any line has gone to the kitchen.
  // Unsent lines keep Remove (lib/voidRules.js canVoidOrder). A sent table keeps it even when
  // every line was voided one by one: the check void is what releases the table and writes the
  // tombstone, as it always did.
  const orderCanVoid = canVoidOrder(items) || (!!activeTableId && hasSent);
  // v5.7.22 — the quick screen's daypart runs on the VENUE clock, same rule
  // as the menu resolver above (v5.7.20): a till on the wrong OS timezone was
  // showing another daypart's best sellers all shift.
  const daypart = daypartOfHour(Math.floor(buildScheduleCtx(_venueTz).nowMinutes / 60));
  const catMeta = CAT_META[cat] || CAT_META.quick;
  const activeQueueCount = orderQueue.filter(o=>o.status!=='collected').length;

  // Smart quick screen (v5.5.962): manual = pins only; auto = best sellers for the
  // current daypart (computed in Back Office, stored on the location); hybrid = pins
  // first, best sellers fill the empty slots. resolveQuickItems is the shared pure
  // resolver — same truth the BO preview uses.
  const assignedSection = deviceConfig?.assignedSection;
  const quickResolved = useMemo(() => resolveQuickItems({
    mode: quickScreenMode,
    pinnedIds: quickScreenIds,
    autoLists: quickScreenAuto?.lists,
    daypart,
    findItem: id => MENU_ITEMS.find(i => i.id === id),
    // v5.6.97: a pinned/ranked id whose item sits outside the device's assigned
    // menu is hidden (not crashed on) — same menu filter as the rest of the grid.
    isBlocked: i => eightySixIds.includes(i.id) || i.archived || i.visibility?.pos === false || !itemInAllowedCats(i, allowedCatIds),
    slots: 16,
  }), [quickScreenMode, quickScreenIds, quickScreenAuto, daypart, MENU_ITEMS, eightySixIds, allowedCatIds]);
  const quickItems = quickResolved.items;

  // When the main category changes, reset the subcategory selection
  useEffect(() => { setSubCat(null); }, [cat]);

  // 5.12.31 (lib/menuRules.js rule 9): a category whose rows are all option only sub items
  // (the importer's Cheeses, a brought in option group) is not on the strip: nothing in it can
  // be rung up. The kiosk, online and QR already left such a section out.
  // 5.12.113 (Peter, 26 Nov 2026, Mozz Sandy: "Pizza Options, 0 items", still on the strip): the rule
  // was handed MENU_ITEMS, which has ALREADY had the option only sub items taken out (rule 1,
  // above). So it saw a category with nothing in it at all, which it leaves alone, and never hid
  // one on this screen. It must be handed the store's own rows (rawItems), as the bar and phone are.
  const optionOnlyCats = useMemo(() => optionOnlyCategoryIds(menuCategories, rawItems, { hiddenOn: 'pos' }), [menuCategories, rawItems]);

  // Find subcategories of the active category
  const subCategories = useMemo(() =>
    menuCategories.filter(c => c.parentId === cat && !optionOnlyCats.has(c.id)).sort((a,b) => (a.sortOrder||0)-(b.sortOrder||0)),
  [cat, menuCategories, optionOnlyCats]);

  const catItems = useMemo(() => {
    if (cat === 'quick') return quickItems;
    // v5.6.97: itemInAllowedCats keeps the grid honest if the selected cat goes
    // out-of-menu mid-session (e.g. a profile change pins a different menu).
    const base = MENU_ITEMS.filter(i => !i.archived && !isOptionOnlyItem(i) && !i.parentId && itemInAllowedCats(i, allowedCatIds))
      .slice().sort(compareMenuItems);   // v5.11.111: position, then creation order
    const inCat = (i, id) => i.cat === id || (i.cats||[]).includes(id);
    let items;
    if (subCat) items = base.filter(i => inCat(i, subCat));
    else if (subCategories.length > 0) {
      const subIds = subCategories.map(s => s.id);
      items = base.filter(i => inCat(i, cat) || subIds.some(sid => inCat(i, sid)));
    } else {
      items = base.filter(i => inCat(i, cat));
    }
    // Inject spacers from category config — pure layout cells, zero data
    const activeCat = menuCategories.find(c => c.id === (subCat || cat));
    const rawSpacers = activeCat?.spacerSlots || [];
    if (!rawSpacers.length) return items;
    const spacers = rawSpacers.map(s => typeof s === 'object' ? s : { id: `spacer-${s}`, sortOrder: s });
    const all = [
      ...items,
      ...spacers.map(s => ({ _spacer: true, id: s.id, sortOrder: s.sortOrder })),
    ].sort(compareMenuItems);
    return all;
  }, [cat, subCat, subCategories, MENU_ITEMS, quickItems, menuCategories, allowedCatIds]);

  const displayItems = useMemo(() => {
    if (!search.trim()) return catItems;
    const q = search.toLowerCase();
    // v5.6.97: search respects the device's assigned menu — items outside it
    // must not surface here when the rail already hides their categories.
    return MENU_ITEMS.filter(i =>
      !i.archived && !isOptionOnlyItem(i) && !i.parentId &&
      itemInAllowedCats(i, allowedCatIds) &&
      ((i.menuName||i.name||'').toLowerCase().includes(q) || i.description?.toLowerCase().includes(q))
    );
  }, [cat, search, catItems, MENU_ITEMS, allowedCatIds]);

  // 5.12.123: a Combo is ONE block in the order panel (lib/combo.js orderBlocks): its line and its
  // picks under it, above the course groups. The lines grouped by course below are every OTHER line.
  // Courses still count every line (a pick fires with its own course), so Fire is offered for a
  // course that holds only picks.
  const comboBlocks = useMemo(() => orderBlocks(items).filter(b => b.kind === 'combo'), [items]);
  const byCourse = useMemo(()=>{
    const inBlock = new Set(comboBlocks.flatMap(b => [b.parent.uid, ...b.picks.map(p => p.uid)]));
    const g = {};
    items.forEach(item => { if (inBlock.has(item.uid)) return; const c=item.course??1; if(!g[c])g[c]=[]; g[c].push(item); });
    return g;
  },[items, comboBlocks]);
  const courseNums = Object.keys(byCourse).map(Number).sort();
  const allCourseNums = useMemo(() => [...new Set(items.filter(i => !i.noKitchen).map(i => i.course ?? 1))].sort(), [items]);
  const nextToFire = allCourseNums.find(c=>c>1&&!firedCourses.includes(c)&&(firedCourses.includes(c-1)||firedCourses.includes(1)));
  // What the POS knows for the Combo rules (does a pick's product have options to change?). Only
  // worked out while a Combo is on the order.
  const _modGroupDefsNow = useStore(s => s.modifierGroupDefs);
  const _hasCombo = comboBlocks.length > 0;
  const comboOptionCtx = useMemo(() => (_hasCombo ? comboPosContext({
    menuItems: rawItems, eightySixIds, dailyCounts, orderType: activeTableId ? 'dine-in' : orderType,
    modifierGroupDefs: _modGroupDefsNow || [], instructionGroupDefs: instructionGroupDefs || [],
  }) : null), [_hasCombo, rawItems, eightySixIds, dailyCounts, orderType, activeTableId, _modGroupDefsNow, instructionGroupDefs]);

  // 5.12.115 (lib/soldAs.js): an order cannot become an order type one of its lines is not sold
  // on (wine on a takeaway). The switch is refused with the names, and the caller is told (false).
  const handleTypeChange = (t) => {
    const stuck = linesNotSoldAs(items, t, rawItems);
    if (stuck.length) { showToast(switchBlockedWords(stuck, t, activeWord), 'error'); return false; }
    if (t!=='dine-in') {
      // v5.5.799: quick-service venues — 'Not needed' skips the customer prompt on
      // takeaway/collection entirely; the order carries its short ref like an unnamed walk-in.
      // Drive thru follows takeaway here (16 Sep 2026). 30 Sep 2026: the rule lives in
      // lib/customerDetailsRule.js, the same one the customer form and Send read.
      if (!promptsOnTypeChange({ orderType: t, mode: takeawayCustomerDetails })) { setOrderType(t); return true; }
      setPendingOrderType(t); setShowCustomerModal(true);
    }
    else { setOrderType('dine-in'); clearCustomer(); }
    return true;
  };

  // 5.12.123: the allergens a tap on this product brings onto the order before anything else is
  // asked. A Combo with steps: its own, and those of every product its steps pick by themselves.
  const allergensOnAdd = (item) => (comboHasSteps(item) ? selfPickAllergens(item, useStore.getState().comboContext(item)) : (item.allergens || []));
  const handleItemTap = (item) => {
    if (eightySixIds.includes(item.id)) { showToast(`${item.name} is 86'd`,'error'); return; }
    // 5.12.115 (Peter, 26 Nov 2026: "grey it out and say not available for X order type when
    // clicked"): the tile is greyed, and a tap says why. Nothing is added.
    if (!isSoldAs(item, orderType, rawItems)) { showToast(notSoldAsWords(item, orderType, activeWord), 'error'); return; }
    // v5.5.311: also block when this item's tracked stock is exhausted, even if
    // it isn't (yet) in eightySixIds. Guards the cross-device oversell window
    // where another terminal sold the last unit (dailyCounts arrives via
    // realtime ahead of / alongside the auto-86).
    const _dc = useStore.getState().dailyCounts || {};
    const _stock = _dc[item.id];
    if (_stock && typeof _stock.remaining === 'number' && _stock.remaining <= 0) {
      showToast(`${item.name} is out of stock`,'error'); return;
    }
    // v5.5.189: block item if ALL options in any required modifier group are 86'd.
    // The combo/modifiable item can't be fulfilled if no choices remain.
    const _modGroupDefs = useStore.getState().modifierGroupDefs || [];
    // 5.12.123: a Combo with steps asks no option groups of its own (its steps do the asking).
    const assignedGroups = comboHasSteps(item) ? [] : (item.assignedModifierGroups || []);
    for (const ag of assignedGroups) {
      const def = _modGroupDefs.find(d => d.id === ag.groupId);
      if (!def || (def.min || 0) === 0) continue; // not required — skip
      const opts = def.options || [];
      if (opts.length === 0) continue;
      const availableOpts = opts.filter(opt => {
        // 15 Dec 2026: the option's link first, its name only when it has no link (lib/menuRules
        // resolveOptionItem), looked up in the store's every row as the option step does
        // (InlineItemFlow optionRows). MENU_ITEMS leaves out sub items that are only options, so an
        // option with no link whose sub item was 86'd was counted as still on sale.
        const optItemId = resolveOptionItem(opt, rawItems || []).id;
        return !optItemId || !eightySixIds.includes(optItemId);
      });
      if (availableOpts.length === 0) {
        showToast(`${item.name} unavailable — all ${def.name || 'required'} options are 86'd`, 'error');
        return;
      }
    }
    // 5.12.123: a Combo is warned on for its own allergens AND those of every product its steps
    // pick by themselves (nobody taps those, so nothing else would warn). lib/combo.js selfPickAllergens.
    // 5.12.197: an alcohol product at a venue that checks ID on every sale: scan the ID first.
    const _c21 = useStore.getState().challenge21Config;
    if (!isTrainingMode() && scanEverySale(_c21) && idOkFor.current !== (activeTableId || 'walk-in') && isAlcoholItem(item, _c21, MENU_ITEMS)) {
      setIdGate({ item }); return;
    }
    if (allergens.some(a=>allergensOnAdd(item).includes(a))) { setPendingItem(item); return; }
    openFlow(item);
  };
  // 5.12.123 (Peter, 27 Nov 2026): a Combo with steps. It cannot be made right now: say why and
  // open nothing. Every step fills itself and nothing needs an answer (a fixed Combo): it is added
  // in one tap, and each pick can still be changed on the order. Otherwise walk the steps.
  const openCombo = (item) => {
    const st = useStore.getState();
    const ctx = st.comboContext(item);
    const cant = comboUnsellable(item, ctx);
    if (cant) { showToast(cant, 'error'); return; }
    const steps = comboSteps(item);
    if (comboIsFixed(steps, ctx)) {
      let n = 0;
      const picks = startingPicks(steps, ctx, (stepId, entryId) => ({ key: `fx-${++n}`, stepId, entryId, itemId: ctx.sizesOf(entryId).length ? null : entryId, mods: [], notes: '', answers: null, configured: false }));
      if (!comboMissing(steps, picks, ctx)) {
        const r = addCombo(item, picks);
        if (r.ok) showToast(`${item.menuName || item.name} added`, 'success');
        return;
      }
    }
    setModalItem(null); setEditLine(null); setEditPick(null);
    setRightTab('menu');
    setComboItem(item);
  };
  const openFlow = (item) => {
    if (isOptionOnlyItem(item)) return;
    // A Combo with NO steps is the product it always was and goes on as before.
    if (comboHasSteps(item)) { openCombo(item); return; }

    // Variant parent: detected by type OR by having linked children
    const variantChildren = MENU_ITEMS
      .filter(i => i.parentId === item.id && !i.archived && !eightySixIds.includes(i.id))
      .sort(compareMenuItems);
    if (item.type === 'variants' || variantChildren.length > 0) {
      if (variantChildren.length > 0) {
        setModalItem({
          ...item,
          type: 'variants',
          variantLabel: item.variantLabel || 'Size',
          variants: variantChildren.map(c => ({
            id: c.id,
            label: c.menuName || c.name,
            price: c.pricing?.base ?? c.price ?? 0,
            _childItem: c,
          })),
        });
        return;
      }
    }

    // type='simple' always skips modal — even if stale modifier data exists in the record
    const needsModal = item.type !== 'simple' && (
      item.assignedModifierGroups?.length > 0
      || item.assignedInstructionGroups?.length > 0
      || item.modifierGroups?.length > 0
      || ['modifiable','modifiers','pizza'].includes(item.type)
    );

    if (!needsModal) {
      // v5.11.81 round 1: "added" only when the line really was added (a row with no price is refused).
      const line = addItem(item, [], null, { displayName: item.menuName || item.name, qty: 1, linePrice: item.pricing?.base ?? item.price ?? 0 });
      if (!line) return;
      showToast(`${item.menuName || item.name} added`, 'success');
      setLastAddedUid(item.id);
      setTimeout(() => setLastAddedUid(null), 300);
      return;
    }
    setModalItem(item);
  };

  // v5.7.27 — booking pre-order lines seat bare ("16oz Ribeye", nobody asked
  // how the guest wants it cooked). A line qualifies for tap-to-set-options
  // when it came from a pre-order, hasn't been sent/voided, has NO options
  // chosen yet, and its menu item actually has options to choose (modifier /
  // instruction groups or variants — same shape as the tile's hasOptions
  // check). Pizza config can't run in InlineItemFlow, so pizza is excluded.
  // Non-preorder lines never get this — no new tap behaviour on them.
  // 10 Sep 2026 review: a guest's pick arrives with a size or options already,
  // but a REQUIRED instruction group (a cooking temperature) may still be
  // unanswered, so the badge stays until it is (same per item min rule as
  // InlineItemFlow, preorderChoices.missingInstructionGroups).
  const lineNeedsOptions = (line) => {
    if (isComboLine(line)) return false;   // 5.12.123: a Combo pick has its own Change (openPickOptions)
    if (!line?.fromPreorder || line.voided || line.status === 'sent') return false;
    const mi = MENU_ITEMS.find(m => m.id === line.itemId);
    if ((line.mods?.length || 0) > 0 || line.variantName) {
      if (!mi || mi.type === 'pizza') return false;
      return missingInstructionGroups({ item: mi, rows: MENU_ITEMS, instDefs: instructionGroupDefs, mods: line.mods }).length > 0;
    }
    if (!mi || mi.type === 'pizza') return false;
    const hasVariants = mi.type === 'variants' || (childrenByParent.get(mi.id)?.length > 0);
    return hasVariants
      || (mi.assignedModifierGroups?.length > 0)
      || (mi.assignedInstructionGroups?.length > 0)
      || (mi.modifierGroups?.length > 0);
  };
  const openLineOptions = (line) => {
    const mi = MENU_ITEMS.find(m => m.id === line.itemId);
    if (!mi) return;
    setModalItem(null);
    setRightTab('menu');
    setEditLine({ uid: line.uid, menuItem: mi, basePrice: line.price, qty: line.qty || 1 });
  };
  // 5.12.123: Change on a pick of a Combo already on the order: its product's own option flow,
  // opened with what it already has. Only before the Combo has gone to the kitchen.
  const pickCanChange = (line) => {
    if (!isComboPick(line) || line.voided) return false;
    const row = rawItems.find(r => r.id === (line.comboEntryId ?? line.itemId));
    // 5.12.127: a pick of a step whose products go exactly as they are is never changed (Peter: "dont
    // allow modification of a product so like the pizzas").
    const entry = line.comboEntryId ?? line.itemId;
    const comboRow = rawItems.find(r => comboHasSteps(r) && comboSteps(r).some(s => s.id === line.comboStepId && s.products.some(p => p.itemId === entry)));
    // 5.12.176: an included item opens only when its add ons are allowed.
    if (comboRow && entryAsIs(comboSteps(comboRow).find(s => s.id === line.comboStepId), entry)) return false;
    return !!row && !!comboOptionCtx && comboOptionCtx.hasOptions(row);
  };
  const openPickOptions = (line) => {
    setModalItem(null); setEditLine(null); setComboItem(null);
    setRightTab('menu');
    setEditPick({ uid: line.uid });
  };

  const handleSave = () => {
    // Save the session (seat the table) with or without items — no kitchen send
    if (!activeTableId) return;
    const label = activeTable?.label || activeTableId;
    saveTableSession(activeTableId, covers);
    setActiveTableId(null);
    showToast(`Table ${label} — saved`, 'success');
  };

  // 30 Sep 2026 (Peter, Coffee Boy): coffee shops with numbered flags and no fixed tables. With
  // the profile switch on, a dine in walk in order must have its flag number before it is sent
  // or paid, whichever comes first, and staff cannot skip it (lib/tillOrderType.js). The order
  // then goes to the kitchen as "Table <n>", like a kiosk flag order, with no table picker.
  // 5 Nov 2026 (Peter): "I want one screen that has this info and each one can be turned off and
  // on": the flag is one part of the Order details pop up, with the guests, the order type and
  // "New customer?" (needsOrderDetails says which parts are still to ask, or null).
  // 24 Nov 2026: an order taken for a new check on a table (New check on the floor plan) has its
  // table already, so Send and Pay look at it BEFORE the pop up below and never ask it for a
  // flag, guests or an order type.
  const forNewCheck = !activeTableId && newCheckFor ? newCheckFor : null;
  const detailsNeeded = needsOrderDetails({ deviceConfig, orderType, activeTableId, walkInOrder });
  // Make the check now, at Send or Pay (lib/tableChecks.js newCheckTarget decides where, fresh:
  // the table may have been paid on another till since New check was tapped). Returns the new
  // check's table, or null when the table has gone (the order stays here as a walk in).
  const placeNewCheck = () => {
    const st = useStore.getState();
    const target = newCheckTarget(st.tables, st.newCheckFor?.tableId);
    if (!target) {
      st.cancelNewCheck();
      showToast('That table is no longer on the floor. The order is still here.', 'error');
      return null;
    }
    const cust = st.customer;
    if (target.action === 'split') st.splitTableCheck(target.tableId, items, st.staff?.name);
    else st.seatTableWithItems(target.tableId, items, { server: st.staff?.name || 'Server', covers: 1 });
    const after = useStore.getState();
    const made = after.tables.find(t => t.id === after.activeTableId);
    if (!made) return null;
    // The customer staff attached to the order goes onto the check with it.
    if (cust && (cust.name || cust.phone)) after.setSessionCustomer(made.id, cust);
    return made;
  };
  const walkInFlag = !activeTableId ? orderFlag(walkInOrder, orderType) : null;
  // Pay: the allergen gate, then checkout (the flag, when needed, is asked before this).
  const proceedToCheckout = () => {
    const hasAllergens = items.some(i=>!i.voided&&i.allergens?.length);
    if (hasAllergens) setShowAllergenGate(true);
    else setShowCheckout(true);
  };
  const openCheckout = () => {
    // A new check is made first, then paid like any table check (paying fires its unsent lines).
    if (forNewCheck) { if (!items.length || !placeNewCheck()) return; proceedToCheckout(); return; }
    if (detailsNeeded) { setDetailsFor('pay'); return; }
    proceedToCheckout();
  };
  // The pop up's answers: onto the order first (sync: sendToKitchen below reads the store fresh),
  // then the order type if staff picked one. A type that needs the customer's details (takeaway
  // with details required, delivery) opens that form instead and stops here: staff press Send or
  // Pay again, and the pop up does not come back (every part is answered). Otherwise the order
  // goes on: a dine in order with a flag sends as Table <n>; anything else takes the usual Send
  // path (the counter / table picker, or straight through), or the usual Pay gates.
  const onDetailsEntered = (answers) => {
    const next = detailsFor;
    setDetailsFor(null);
    setWalkInOrderDetails(answers);
    if (answers.orderType && answers.orderType !== orderType) {
      // A line on the order is not sold on that order type: the switch was refused and said so.
      // Stop here, or the order would be sent or paid on the old order type.
      if (handleTypeChange(answers.orderType) === false) return;
      if (promptsOnTypeChange({ orderType: answers.orderType, mode: takeawayCustomerDetails })) return;
    }
    const fresh = useStore.getState();
    const flag = orderFlag(fresh.walkInOrder, fresh.orderType);
    if (next === 'send') {
      if (flag) {
        setShowCheckout(false);
        sendToKitchen();
        clearWalkIn();
        showToast(`${flagTableLabel(flag)} sent`, 'success');
      } else {
        handleSend({ afterDetails: true });
      }
    } else if (next === 'pay') {
      proceedToCheckout();
    }
  };

  // afterDetails: called from onDetailsEntered, whose answers are on the store but not yet in
  // this render's props, so the pop up is not asked again and the type is read fresh.
  const handleSend = ({ afterDetails = false } = {}) => {
    // Walk-in with no table
    if (!activeTableId) {
      if (!items.length) { showToast('No items on order', 'error'); return; }
      // 24 Nov 2026 (Peter, Provo): New check on the floor plan. The order becomes a separate
      // check on that table and goes to the kitchen, the same steps the Send screen's
      // "New separate check" runs. No pop up and no picker: the table is already chosen.
      if (useStore.getState().newCheckFor) {
        const made = placeNewCheck();
        if (!made) return;
        const st = useStore.getState();
        setShowCheckout(false);
        st.sendToKitchen();
        st.clearWalkIn();
        setActiveTableId(null);
        setSurface('tables');
        showToast(`${made.label} sent to kitchen`, 'success');
        return;
      }
      // 30 Sep 2026 / 5 Nov 2026: the Order details pop up first (profile switches);
      // onDetailsEntered then sends as Table <n> or comes back here.
      if (!afterDetails && detailsNeeded) { setDetailsFor('send'); return; }
      // Read fresh from the store: after the pop up this render's orderType / customer are stale.
      const fresh = useStore.getState();
      const typeNow = fresh.orderType;
      const customerNow = fresh.customer;
      const walkInFlag = orderFlag(fresh.walkInOrder, typeNow);
      // An order that already has its flag (typed at Pay then backed out, or reopened from
      // Orders) sends as Table <n> too: the counter / table picker would seat it on a real table.
      if (walkInFlag) {
        setShowCheckout(false);
        sendToKitchen();
        clearWalkIn();
        showToast(`${flagTableLabel(walkInFlag)} sent`, 'success');
        return;
      }
      // v4.6.5 Bug 1: if user already picked takeaway/collection/delivery AND gave customer
      // details, skip the SendWithoutTableModal — it was forcing them to re-pick the type
      // and losing the original orderType (Bug 2 downstream).
      // v5.5.799: 'Not needed' mode — takeaway/collection sends straight through with no
      // customer prompt. An empty-name customer means Orders Hub falls back to the short
      // order ref (R-number), matching unnamed walk-ins; delivery always needs details.
      // 30 Sep 2026: decided by lib/customerDetailsRule.js (dine in still goes to the send modal).
      if (sendsWithoutPrompt({ orderType: typeNow, mode: takeawayCustomerDetails, hasName: !!customerNow?.name })) {
        // 30 Sep 2026: a dine in walk in under 'Not needed' is an unnamed counter order (the same
        // shape the send modal's Counter choice writes), so Orders shows its short ref.
        if (!customerNow?.name) setCustomer(typeNow === 'dine-in' ? { name: '', isASAP: true, channel: 'counter' } : { name: '', isASAP: true });
        const name = customerNow?.name;
        const type = usVenue ? activeOrderType(typeNow) : ORDER_TYPE_LABEL[typeNow] || typeNow;
        setShowCheckout(false);
        sendToKitchen();
        // v4.6.5 follow-up: clear the POS after send, matching every OrderTypeModal branch
        // (counter/takeaway/collection/delivery/dine-in/bar). Without this, items stay in
        // the checkout and the user has no visual cue that the send fired.
        clearWalkIn();
        showToast(name ? `${name} — ${type} sent` : `${type} sent`, 'success');
        return;
      }
      setShowSendModal(true);
      return;
    }
    // Table order — send unsent items to kitchen then save
    if (!items.length) { showToast('Add items before sending to kitchen', 'error'); return; }
    const label = activeTable?.label || activeTableId;
    setShowCheckout(false);
    sendToKitchen();
    setActiveTableId(null);
    showToast(`${label} — sent to kitchen`, 'success');
  };

  // Keep deviceConfig.autoPrintReceiptOnClose + orderNotifications fresh from DB.
  // The cached value may be stale if the profile was edited in Back Office but this
  // terminal hasn't re-applied the profile. Without this, the print-decision logic
  // reads undefined and defaults to 'print', and the new-order notification gate
  // (realtime.js) would keep alerting a terminal the operator just silenced.
  useEffect(() => {
    const sync = async () => {
      const profId = deviceConfig?.profileId;
      if (!profId) return;
      try {
        const { data, error } = await supabase
          .from('device_profiles')
          .select('auto_print_receipt_on_close, order_notifications')
          .eq('id', profId)
          .single();
        if (error || !data) return;
        const apcChanged = deviceConfig?.autoPrintReceiptOnClose !== data.auto_print_receipt_on_close;
        const notifChanged = (deviceConfig?.orderNotifications !== false) !== (data.order_notifications !== false);
        if (apcChanged || notifChanged) {
          const next = {
            ...deviceConfig,
            autoPrintReceiptOnClose: data.auto_print_receipt_on_close,
            orderNotifications: data.order_notifications !== false,
          };
          setDeviceConfig(next);
          // realtime.js reads orderNotifications from the live store first but also
          // falls back to this cached config — keep both in step.
          try {
            const ls = JSON.parse(localStorage.getItem('rpos-device-config') || '{}');
            localStorage.setItem('rpos-device-config', JSON.stringify({ ...ls, orderNotifications: data.order_notifications !== false }));
          } catch { /* non-fatal */ }
        }
      } catch (e) {
        console.warn('[POSSurface] deviceConfig sync failed:', e?.message || e);
      }
    };
    sync();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deviceConfig?.profileId]);

  const handlePayComplete = (paymentInfo = {}) => {
    setShowCheckout(false);
    // v5.11.118 (Drop C): the gift card lines this check sold, read BEFORE the close clears them.
    // After the close ran, GiftActivateModal puts each one on a card (code, or print a new card).
    const soldGiftLines = giftLinesOf(items);

    // ── Snapshot everything needed to print the customer receipt BEFORE
    //    we clear the table/walk-in. After clear, items/session are gone.
    const shouldPrint = paymentInfo.printReceipt !== false
      && (deviceConfig?.autoPrintReceiptOnClose !== false || paymentInfo.printReceipt === true);

    const receiptSnapshot = shouldPrint ? (() => {
      const nonVoided = items.filter(i => !i.voided);
      const tip = paymentInfo.tip || 0;
      // v5.9.12: the bill as CHARGED, with any promo / loyalty credit in the
      // tax basis (the same recompute the store's close does). UK inclusive:
      // no added-on tax, so this is exactly `total` and the old breakdown.
      const charged = getPOSTotals({ creditDiscounts: creditDiscountsFromPayment(paymentInfo) });
      const grand = charged.total + tip;
      let taxBreakdown = null;
      if (taxCtxHasConfig(taxCtx)) taxBreakdown = charged.tax || null;
      // 30 Sep 2026: a flag order prints "Table 30" too (the closed check books the same label).
      const tableLabel = activeTable?.label || flagTableLabel(walkInFlag) || null;
      const server = session?.server || staff?.name || null;
      // Use a timestamp-based ref; the durable closed_checks row gets its own
      // ref inside the store, but the printer only needs a stable display
      // string and an idempotency key (which printService generates itself).
      // Placeholder — will be overwritten after clearTable/recordWalkInClosed runs,
      // using the store-assigned "#NNNN" ref from the freshly appended closedCheck.
      const ref = 'PENDING';
      // 29 Oct 2026 (v5.11.114): the bill's discounts print as named lines under Subtotal. The
      // printer always could (printDoc, v5.5.853); the till never handed it the list.
      const st = useStore.getState();
      const liveDiscounts = st.activeTableId ? (st.tables.find(t => t.id === st.activeTableId)?.session?.discounts || []) : (st.walkInOrder?.discounts || []);
      const discounts = receiptDiscountLines(nonVoided, liveDiscounts, autoDiscounts);
      return {
        location,
        // 30 Sep 2026: each loyalty reward prints on its own line (two stamp cards on one order).
        check: { ref, server, tableLabel, orderType, covers, method: paymentInfo.method, customer, processor: paymentInfo.processor || null, cardReceipt: paymentInfo.cardReceipt || null, loyaltyRewards: receiptRewardLines(paymentInfo.loyaltyRedemption), discounts },
        items: nonVoided,
        totals: { subtotal, service, tip, grand, taxBreakdown },
      };
    })() : null;

    // ── v5.7.5 TIP ON PRINTED RECEIPT: the merchant slip ──────────────────────
    // Gated on paymentInfo.capture - the server attaches it ONLY when this sale
    // authorised as a manual-capture (tip-on-receipt) job, which itself required
    // the venue setting ON, an Adyen/demo card payment, and this main-POS
    // surface. So capture-presence IS "setting on AND card AND main POS", proven
    // server-side rather than re-derived here (method-string sniffing was the
    // trap: 'gift_card'.includes('card') is true). Belt anyway: the store's
    // venue flag must agree. Independent of the customer-receipt auto-print
    // toggle - without this slip there is nowhere for the guest to write the
    // tip. Training never reaches here with a capture (training jobs never
    // dispatch), and the print call below sits inside the training gate too.
    const tipSlipSnapshot = (paymentInfo.capture && useStore.getState().tipOnReceipt?.enabled) ? {
      location,
      check: {
        ref: 'PENDING',
        server: session?.server || staff?.name || null,
        tableLabel: activeTable?.label || flagTableLabel(walkInFlag) || null,
        orderType,
        method: paymentInfo.method,
        cardReceipt: paymentInfo.cardReceipt || null,
        paymentIntents: null,
      },
      totals: {
        grand: Number.isFinite(Number(paymentInfo.capture.auth_minor))
          ? Number(paymentInfo.capture.auth_minor) / 100
          : total + (paymentInfo.tip || 0),
      },
    } : null;

    // v4.4.7: Wrap state mutations in try/catch so a throw inside clearTable/
    // recordWalkInClosed does NOT prevent the auto-print dispatch. Print is
    // fire-and-forget via the durable print_jobs queue.
    console.info('[PayComplete] shouldPrint=', shouldPrint, 'deviceConfig.apc=', deviceConfig?.autoPrintReceiptOnClose, 'paymentInfo.printReceipt=', paymentInfo.printReceipt);
    try {
      if (activeTableId) {
        // v5.5.792: unsent/held lines now fire INSIDE clearTable (store choke point,
        // shared with MPOS) as one combined payment-time send. The old pre-fire here
        // was also broken — it read the table row (not .session), so hasUnsent was
        // always false and table orders paid with unsent items never fired.
        clearTable(activeTableId, paymentInfo);
        showToast('Payment complete, table cleared', 'success');
        // v5.11.118: a gift card sale keeps the till here until its card is loaded or printed
        // (the activation modal lives on this surface); GiftActivateModal's close goes to tables.
        if (!soldGiftLines.length || isTrainingMode()) setSurface('tables');
      } else {
        // v5.5.792: unsent lines fire INSIDE recordWalkInClosed (store choke point)
        // as one combined send — all courses at once, no holds, no double-fire.
        recordWalkInClosed(useStore.getState().walkInOrder, orderType, customer, paymentInfo);
        clearWalkIn();
        showToast('Payment complete', 'success');
      }
      // v4.4.9: reset attached customer + allergen filter so the next walk-in/seat starts clean
      clearCustomer();
      clearAllergens();
    } catch (mutErr) {
      console.error('[PayComplete] State mutation failed — continuing to print:', mutErr?.message || mutErr);
    }

    // Fire-and-forget: dispatch happens via the durable print_jobs queue so
    // a failed printer doesn't block the UI. Errors surface via StatusDrawer.
    if (receiptSnapshot) {
      // Pull the real ref from closedCheck that clearTable/recordWalkInClosed
      // just appended. Fall back to a short timestamp if for any reason the
      // store didn't record one (shouldn't happen, but print should never fail here).
      const closedChecks = useStore.getState().closedChecks;
      // v5.5.316: newest check is at index 0 (records are prepended with
      // [record, ...]). Was reading length-1 (the OLDEST check), so the printed/
      // emailed receipt carried the wrong order ref whenever >1 check existed.
      const freshRef = closedChecks[0]?.ref
        || ('#' + Date.now().toString().slice(-4));
      receiptSnapshot.check.ref = freshRef;
      // TRAINING MODE: don't auto-print a physical customer receipt on close.
      if (isTrainingMode()) {
        console.info('[PayComplete] training mode — auto-print suppressed');
      } else {
        console.info('[PayComplete] dispatching auto-print with ref=', freshRef);
        // v5.5.835: printReceipt now returns { ok:false, reason:'no-printer' } instead of
        // silently browser-printing when this till has no receipt printer mapped. Surface
        // it — a receipt going nowhere with no warning is what caused this whole fix.
        printService.printReceipt(receiptSnapshot).then(result => {
          if (!result?.ok) {
            useStore.getState().showToast?.(`Receipt not printed: ${result?.error || 'no printer set for this device'}`, 'error');
          }
        }).catch(err => {
          console.warn('[Print] Auto-print on close failed:', err?.message || err);
          useStore.getState().showToast?.(`Receipt print failed: ${err?.message || err}`, 'error');
        });
      }
    } else {
      console.info('[PayComplete] no receiptSnapshot — auto-print skipped');
    }

    // v5.11.118 (Drop C): a gift card sold on this check is a liability with no card until it is
    // loaded or issued. The closed check the store just appended (newest at index 0) carries the id
    // (closed_checks.id) gift-load / gift-issue dedupe on. Training mode commits nothing, so no card.
    if (soldGiftLines.length) {
      if (isTrainingMode()) {
        showToast('Training mode: no gift card is issued', 'info');
      } else {
        const closed = useStore.getState().closedChecks[0] || null;
        setGiftActivate({
          closedCheckId: closed?.id || paymentInfo.closedCheckId || null,
          checkRef: closed?.ref || null,
          items: soldGiftLines,
          server: session?.server || staff?.name || null,
          then: activeTableId ? 'tables' : null,
        });
      }
    }

    // v5.7.5 - merchant tip slip, after the customer receipt so the printer
    // hands them over in the order staff pass them across the counter.
    // Training-gated like the receipt; its own guard key stops cross-tab
    // duplicates without eating the customer receipt (see printMerchantTipSlip).
    if (tipSlipSnapshot && !isTrainingMode()) {
      const freshSlipRef = useStore.getState().closedChecks[0]?.ref
        || ('#' + Date.now().toString().slice(-4));
      tipSlipSnapshot.check.ref = freshSlipRef;
      printService.printMerchantTipSlip(tipSlipSnapshot).then(result => {
        if (!result?.ok) {
          useStore.getState().showToast?.(`Tip slip not printed: ${result?.error || 'no printer set for this device'}`, 'error');
        }
      }).catch(err => {
        console.warn('[Print] Merchant tip slip failed:', err?.message || err);
        useStore.getState().showToast?.(`Tip slip print failed: ${err?.message || err}`, 'error');
      });
    }
  };

  const seatList = useMemo(()=>{ const a=['shared']; for(let i=1;i<=covers;i++)a.push(i); return a; },[covers]);

  // 30 Sep 2026 (Peter, Coffee Boy: "On dine in the Add customer button has vanished. It needs to
  // be under the order type as well for quick adding"): the customer chip, or the Add customer
  // button, in ONE place for every order type. The walk in header shows it under the order type
  // bar (dine in included); the table header shows it under the table, which had no way to add a
  // customer from the till at all (only the floor plan's "+ Add guest"). It opens the customer
  // form explicitly: what the form asks for follows the venue's customer details setting
  // (lib/customerDetailsRule.js), so nothing here re-forces a name or a phone.
  const customerRow = () => (
    <>
    {/* Named order: show customer name even on dine-in type */}
    {customer&&(
      <div style={{background:'var(--bg3)',borderRadius:10,padding:'8px 12px',marginTop:8,display:'flex',alignItems:'center',gap:10,border:'1px solid var(--bdr)'}}>
        <div style={{width:32,height:32,borderRadius:'50%',background:'var(--acc-d)',border:'1.5px solid var(--acc-b)',display:'flex',alignItems:'center',justifyContent:'center',fontSize:11,fontWeight:800,color:'var(--acc)',flexShrink:0}}>{customerInitials(customer.name, customer.phone)}</div>
        <div style={{flex:1,minWidth:0}}>
          <div style={{fontSize:13,fontWeight:700,color:'var(--t1)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{customerLabel(customer.name)}{stampChip(customer.stampSummary) ? <span style={{fontSize:11,fontWeight:800,color:'var(--acc)',marginLeft:6,display:'inline-flex',alignItems:'center',gap:3,verticalAlign:'-1px'}}><EmojiIcon value={customer.stampSummary[0]?.icon} fallback="cup" size={12} />{stripEmoji(stampChip(customer.stampSummary))}</span> : null}</div>
          <div style={{fontSize:11,color:'var(--t3)'}}>{showPhone(customer.phone)}{orderType==='collection'?<> · {customer.isASAP?<><Icon name="bolt" size={11} style={{display:'inline-block',verticalAlign:'-2px',marginRight:4}} />ASAP</>:<><Icon name="clock" size={11} style={{display:'inline-block',verticalAlign:'-2px',marginRight:4}} />{storedTime(customer.collectionTime)}</>}</>:orderType==='dine-in'?(activeTableId?' · Guest':' · Named order'):''}</div>
          {/* v5.5.894: persistent allergy warning — the attach toast is only ~3s */}
          {Array.isArray(customer.allergens)&&customer.allergens.length>0&&(
            <div style={{fontSize:11,fontWeight:800,color:'var(--red)',marginTop:2}}>
              <Icon name="warn" size={12} style={{display:'inline-block',verticalAlign:'-2px',marginRight:4}} />ALLERGY: {customer.allergens.map(a=>(ALLERGENS.find(x=>x.id===a)?.label||a)).join(', ')}
            </div>
          )}
          <TillGuestTags customer={customer} />
          {/* 27 Sep 2026 (Peter: "if a customer adds their number and then a staff member can link that
              to a profile that currently has no number"): a new customer with just a phone, whatever the
              takeaway details setting. Link BEFORE payment (order history makes the profile no longer empty). */}
          {canOfferLink(customer)&&!isTrainingMode()&&(
            <button data-link-member onClick={()=>setLinkMemberFor(customer)} style={{fontSize:11,fontWeight:700,color:'var(--acc)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit',padding:0,marginTop:3,textAlign:'left'}}>Link to existing member</button>
          )}
        </div>
        <button onClick={()=>{setShowCustomerModal(true);setPendingOrderType(orderType);}} style={{fontSize:11,fontWeight:700,color:'var(--acc)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit',padding:0,flexShrink:0}}>Edit</button>
        {/* v5.9.79 (Peter, 26 Sep: "no way to remove a customer from an order in case it's the wrong one") */}
        <button onClick={removeCustomer} aria-label="Remove customer from this order" title="Remove customer from this order" style={{fontSize:13,fontWeight:800,color:'var(--t3)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit',padding:'0 2px',flexShrink:0,lineHeight:1}}>✕</button>
      </div>
    )}
    {!customer&&(
      <button onClick={()=>{setShowCustomerModal(true);setPendingOrderType(orderType);}} style={{width:'100%',padding:'9px 12px',borderRadius:10,cursor:'pointer',fontFamily:'inherit',background:'var(--bg3)',border:'1.5px dashed var(--bdr2)',color:'var(--t3)',fontSize:13,fontWeight:600,display:'flex',alignItems:'center',gap:8,justifyContent:'center',marginTop:8,transition:'all .14s'}}
        onMouseEnter={e=>{e.currentTarget.style.borderColor='var(--acc-b)';e.currentTarget.style.color='var(--acc)';}}
        onMouseLeave={e=>{e.currentTarget.style.borderColor='var(--bdr2)';e.currentTarget.style.color='var(--t3)';}}>
        <Icon name="user" size={15} /> {orderType==='dine-in'?'Add customer':'Add customer details'}
      </button>
    )}
    </>
  );

  return (
    <div style={{display:'flex',flex:1,overflow:'visible',minWidth:0,gap:12}}>

      {/* v5.5.163: Challenge 21 prompt — fires when the alcohol-sale counter hits the threshold */}
      <Challenge21PromptHost/>

      {/* Role-aware sign-in lock. A drawer bound to this device that isn't in a
          tradable state (idle/closed) locks the whole POS: Manager/Admin/cashup gets
          the cash-in denomination screen, everyone else a read-only "ask a manager"
          screen they can only leave by signing out. No drawer bound = no lock (the
          till trades card-only).

          v5.5.190 deleted the copy that used to live here, saying the canonical one
          was "near the end of POSSurface return" — but that copy sat inside the dead
          OrdersHub function, so no till has actually locked since. POSLockOverlay is
          the extracted component; it portals to document.body and re-resolves the
          drawer itself. Mounted ONLY while the lock is needed, so its internal 15s
          drawer poll doesn't run during normal trading (the 60s poll above is the
          steady-state one — see the v5.5.890 note about the leaked poll). !showCashIn
          stops it stacking on the dismissable cash-in opened from the drawer menu. */}
      {_myDrw && _myDrw.status !== 'open' && _myDrw.status !== 'counting' && staff && !showCashIn && (
        <POSLockOverlay />
      )}

      {/* v4.6.54: drawer menu (POSSurface main return) */}
      {showDrawerMenu && (() => {
        let _mDevId = null;
        try { _mDevId = JSON.parse(localStorage.getItem('rpos-device') || '{}')?.id || null; } catch {}
        const _mDrw = Array.isArray(cashDrawers) ? cashDrawers.find(d => d.deviceId === _mDevId) || null : null;
        // No cash drawer bound to this device: still offer till functions that don't need one (waste).
        if (!_mDrw) return (
          <div className="modal-back" style={{ zIndex: 99998 }} onClick={e => e.target === e.currentTarget && setShowDrawerMenu(false)}>
            <div style={{ background:'var(--bg1)', border:'1px solid var(--bdr2)', borderRadius:20, width:'100%', maxWidth:420, padding:'18px 20px', boxShadow:'var(--sh3)' }}>
              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:12 }}>
                <div style={{ fontSize:16, fontWeight:800, color:'var(--t1)' }}>POS functions</div>
                <button onClick={() => setShowDrawerMenu(false)} style={{ background:'transparent', border:'none', fontSize:24, color:'var(--t4)', cursor:'pointer', padding:4 }}>×</button>
              </div>
              <button onClick={() => { setShowDrawerMenu(false); setShowWaste(true); }}
                style={{ width:'100%', padding:'13px', borderRadius:10, border:'1.5px solid var(--bdr2)', background:'var(--bg2)', color:'var(--t1)', fontFamily:'inherit', fontWeight:800, fontSize:14, cursor:'pointer', display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                <span>Record waste</span><span style={{ fontSize:10, fontWeight:500, color:'var(--t4)' }}>spoilage · breakage · spillage</span>
              </button>
              <div style={{ fontSize:11.5, color:'var(--t4)', marginTop:12, lineHeight:1.5 }}>No cash drawer is bound to this device, so cash functions aren’t available. Bind one in Back Office → Devices → Cash drawers.</div>
            </div>
          </div>
        );
        const _mCan = staff?.role === 'Manager' || staff?.role === 'Admin' || (Array.isArray(staff?.permissions) && staff.permissions.includes('cashup'));
        const _mStatus = _mDrw.status || 'idle';
        const _float = Number(_mDrw.currentFloat || 0);
        const _entries = (useStore.getState().pettyCashEntries || []).filter(e => e.drawerId === _mDrw.id).slice(0, 6);
        const _SIGN = { cash_sale: +1, float_in: +1, adjustment: +1, downlift_from_safe: +1, cash_drop: -1, drop: -1, expense: -1, uplift_to_safe: -1, drawer_open: 0 };
        const _TYPE_LABEL = { cash_sale: 'Cash sale', float_in: 'Pay in', expense: 'Pay out', cash_drop: 'Cash drop', drop: 'Cash drop', drawer_open: 'Drawer opened', adjustment: 'Adjustment', uplift_to_safe: 'To safe', downlift_from_safe: 'From safe' };
        const requirePerm = () => {
          if (_mCan) return true;
          useStore.getState().showToast?.('Cashup permission required', 'error');
          return false;
        };
        return (
          <div className="modal-back" style={{ zIndex: 99998 }} onClick={e => e.target === e.currentTarget && setShowDrawerMenu(false)}>
            <div style={{ background:'var(--bg1)', border:'1px solid var(--bdr2)', borderRadius:20, width:'100%', maxWidth:480, maxHeight:'86vh', display:'flex', flexDirection:'column', overflow:'hidden', boxShadow:'var(--sh3)' }}>
              <div style={{ padding:'16px 20px', borderBottom:'1px solid var(--bdr)' }}>
                <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between' }}>
                  <div>
                    <div style={{ fontSize:16, fontWeight:800, color:'var(--t1)' }}>{_mDrw.name}</div>
                    <div style={{ fontSize:11, color:'var(--t3)', marginTop:2, textTransform:'uppercase', letterSpacing:'.07em', fontWeight:700 }}>
                      <span style={{ color: _mStatus === 'open' ? 'var(--grn)' : _mStatus === 'counting' ? 'var(--amb,#e8a020)' : 'var(--t4)' }}>{_mStatus}</span>
                      {' · '}Float <span style={{ color:'var(--t1)', fontFamily:'var(--font-mono)' }}>{money(_float)}</span>
                    </div>
                  </div>
                  <button onClick={() => setShowDrawerMenu(false)} style={{ background:'transparent', border:'none', fontSize:24, color:'var(--t4)', cursor:'pointer', padding:4 }}>×</button>
                </div>
              </div>
              {_mStatus === 'open' && (
                <div style={{ padding:'14px 16px', borderBottom:'1px solid var(--bdr)' }}>
                  <div style={{ display:'grid', gridTemplateColumns:'repeat(3, 1fr)', gap:8 }}>
                    <button disabled={!_mCan} onClick={() => { if (!requirePerm()) return; setShowDrawerMenu(false); setCashAction({ type:'float_in', title:'Pay in cash' }); setCashActionAmount(''); setCashActionReason(''); }}
                      style={{ padding:'14px 8px', borderRadius:10, border:`1.5px solid ${_mCan?'var(--grn)':'var(--bdr)'}`, background:_mCan?'var(--bg2)':'var(--bg3)', color:_mCan?'var(--grn)':'var(--t4)', fontFamily:'inherit', fontWeight:800, fontSize:13, cursor:_mCan?'pointer':'not-allowed', display:'flex', flexDirection:'column', alignItems:'center', gap:2 }}>
                      <span>Pay in</span><span style={{ fontSize:10, fontWeight:500, opacity:.75 }}>+ cash</span>
                    </button>
                    <button disabled={!_mCan} onClick={() => { if (!requirePerm()) return; setShowDrawerMenu(false); setCashAction({ type:'expense', title:'Pay out / expense' }); setCashActionAmount(''); setCashActionReason(''); }}
                      style={{ padding:'14px 8px', borderRadius:10, border:`1.5px solid ${_mCan?'var(--red,#cc5959)':'var(--bdr)'}`, background:_mCan?'var(--bg2)':'var(--bg3)', color:_mCan?'var(--red,#cc5959)':'var(--t4)', fontFamily:'inherit', fontWeight:800, fontSize:13, cursor:_mCan?'pointer':'not-allowed', display:'flex', flexDirection:'column', alignItems:'center', gap:2 }}>
                      <span>Pay out</span><span style={{ fontSize:10, fontWeight:500, opacity:.75 }}>− cash</span>
                    </button>
                    <button disabled={!_mCan} onClick={() => { if (!requirePerm()) return; setShowDrawerMenu(false); setCashAction({ type:'cash_drop', title:'Cash drop to safe' }); setCashActionAmount(''); setCashActionReason(''); }}
                      style={{ padding:'14px 8px', borderRadius:10, border:`1.5px solid ${_mCan?'var(--amb,#e8a020)':'var(--bdr)'}`, background:_mCan?'var(--bg2)':'var(--bg3)', color:_mCan?'var(--amb,#e8a020)':'var(--t4)', fontFamily:'inherit', fontWeight:800, fontSize:13, cursor:_mCan?'pointer':'not-allowed', display:'flex', flexDirection:'column', alignItems:'center', gap:2 }}>
                      <span>Cash drop</span><span style={{ fontSize:10, fontWeight:500, opacity:.75 }}>to safe</span>
                    </button>
                    <button onClick={() => { setShowDrawerMenu(false); openCashDrawer?.({ type:'drawer_open', reason:'No sale (POS)', amount:0 }); }}
                      style={{ padding:'14px 8px', borderRadius:10, border:'1.5px solid var(--bdr2)', background:'var(--bg2)', color:'var(--t2)', fontFamily:'inherit', fontWeight:800, fontSize:13, cursor:'pointer', display:'flex', flexDirection:'column', alignItems:'center', gap:2 }}>
                      <span>No sale</span><span style={{ fontSize:10, fontWeight:500, opacity:.75 }}>open drawer</span>
                    </button>
                    {/* 5.12.321: the gift card balance, here as well as in the Gift window, because the left bar
                        Gift button is hidden when online gift sales are off but cards still work at the POS. */}
                    <button data-testid="drawer-gift-balance" onClick={() => { setShowDrawerMenu(false); useStore.getState().openGiftBalance(''); }}
                      style={{ padding:'14px 8px', borderRadius:10, border:'1.5px solid var(--bdr2)', background:'var(--bg2)', color:'var(--t2)', fontFamily:'inherit', fontWeight:800, fontSize:13, cursor:'pointer', display:'flex', flexDirection:'column', alignItems:'center', gap:2 }}>
                      <span>Gift card</span><span style={{ fontSize:10, fontWeight:500, opacity:.75 }}>check balance</span>
                    </button>
                    <button disabled={!_mCan} onClick={async () => {
                        if (!requirePerm()) return;
                        setShowDrawerMenu(false);
                        // Pop the drawer so the operator can physically count it — that is the
                        // whole point of cashing up. force:true because requirePerm() has already
                        // gated this on the 'cashup' permission, and openCashDrawer's own check is
                        // for 'openDrawer', which a cashier who may cash up might not hold. force
                        // also suppresses its "Drawer opened" toast, keeping the screen clear for
                        // the variance message that lands at the end.
                        openCashDrawer?.({ type:'drawer_open', reason:'Cash up', amount:0, force:true, drawerId:_mDrw.id });
                        const exp = typeof computeExpectedCash === 'function' ? await computeExpectedCash(_mDrw.id) : 0;
                        setExpectedForCashOut(exp);
                        setShowCashOut(true);
                      }}
                      style={{ padding:'14px 8px', borderRadius:10, border:`1.5px solid ${_mCan?'var(--red,#cc5959)':'var(--bdr)'}`, background:_mCan?'var(--red-d, rgba(235,97,97,0.12))':'var(--bg3)', color:_mCan?'var(--red,#cc5959)':'var(--t4)', fontFamily:'inherit', fontWeight:800, fontSize:13, cursor:_mCan?'pointer':'not-allowed', display:'flex', flexDirection:'column', alignItems:'center', gap:2 }}>
                      <span>Cash up</span><span style={{ fontSize:10, fontWeight:500, opacity:.75 }}>close drawer</span>
                    </button>
                    <button onClick={() => { if (!requirePerm()) return; setShowDrawerMenu(false); printShiftReportNow('X'); }}
                      style={{ padding:'14px 8px', borderRadius:10, border:'1.5px solid var(--bdr2)', background:'var(--bg2)', color:'var(--t2)', fontFamily:'inherit', fontWeight:800, fontSize:13, cursor:'pointer', display:'flex', flexDirection:'column', alignItems:'center', gap:2 }}>
                      <span>X report</span><span style={{ fontSize:10, fontWeight:500, opacity:.75 }}>print shift so far</span>
                    </button>
                  </div>
                </div>
              )}
              {(!_mStatus || _mStatus === 'idle') && (
                <div style={{ padding:'14px 16px', borderBottom:'1px solid var(--bdr)' }}>
                  <button onClick={() => { setShowDrawerMenu(false); setShowCashIn(true); }} style={{ width:'100%', padding:'14px', borderRadius:10, border:'1px solid var(--grn-b)', background:'var(--grn-d)', color:'var(--grn)', fontFamily:'inherit', fontWeight:800, fontSize:14, cursor:'pointer' }}>
                    Cash in drawer
                    <div style={{ fontSize:11, fontWeight:500, marginTop:3, opacity:.8 }}>Declare opening float. Drawer opens for trading.</div>
                  </button>
                </div>
              )}
              {_mStatus === 'counting' && (
                <div style={{ padding:'14px 16px', borderBottom:'1px solid var(--bdr)', textAlign:'center', fontSize:13, color:'var(--amb,#e8a020)' }}>
                  Cash-up in progress. Finish from Back Office &rarr; Cash drawers.
                </div>
              )}
              <div style={{ padding:'14px 16px', borderBottom:'1px solid var(--bdr)' }}>
                <button onClick={() => { setShowDrawerMenu(false); setShowWaste(true); }}
                  style={{ width:'100%', padding:'13px', borderRadius:10, border:'1.5px solid var(--bdr2)', background:'var(--bg2)', color:'var(--t1)', fontFamily:'inherit', fontWeight:800, fontSize:14, cursor:'pointer', display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                  <span>Record waste</span><span style={{ fontSize:10, fontWeight:500, color:'var(--t4)' }}>spoilage · breakage · spillage</span>
                </button>
              </div>
              <div style={{ flex:1, overflowY:'auto', padding:'12px 16px' }}>
                <div style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.08em', marginBottom:8 }}>Recent activity</div>
                {_entries.length === 0 ? (
                  <div style={{ fontSize:12, color:'var(--t4)', fontStyle:'italic' }}>No activity yet.</div>
                ) : (
                  _entries.map(e => {
                    const sign = _SIGN[e.type] ?? 0;
                    const amt = Number(e.amount) || 0;
                    const tStr = localeTimeString(new Date(e.timestamp || Date.now()), { hour:'2-digit', minute:'2-digit' });
                    return (
                      <div key={e.id} style={{ display:'grid', gridTemplateColumns: usVenue ? '68px 1fr auto' : '60px 1fr auto', gap:10, padding:'5px 0', fontSize:12, alignItems:'baseline' }}>
                        <span style={{ color:'var(--t4)', fontFamily:'var(--font-mono)' }}>{tStr}</span>
                        <span style={{ color:'var(--t2)' }}>{_TYPE_LABEL[e.type] || e.type}{e.reason ? <span style={{ color:'var(--t4)' }}> &middot; {e.reason}</span> : null}</span>
                        <span style={{ color: sign > 0 ? 'var(--grn)' : sign < 0 ? 'var(--red)' : 'var(--t4)', fontFamily:'var(--font-mono)', fontWeight:700 }}>
                          {sign === 0 ? '—' : (sign > 0 ? '+' : '\u2212') + money(amt)}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* v4.6.54: cash action modal */}
      {cashAction && (() => {
        let _mDevId = null;
        try { _mDevId = JSON.parse(localStorage.getItem('rpos-device') || '{}')?.id || null; } catch {}
        const _mDrw = Array.isArray(cashDrawers) ? cashDrawers.find(d => d.deviceId === _mDevId) || null : null;
        if (!_mDrw) return null;
        const _amt = parseFloat(cashActionAmount) || 0;
        const _valid = _amt > 0 && cashActionReason.trim().length > 0;
        const _btnColor = cashAction.type === 'float_in' ? 'var(--grn)' : cashAction.type === 'expense' ? 'var(--red,#cc5959)' : 'var(--amb,#e8a020)';
        const _placeholder = cashAction.type === 'float_in' ? 'e.g. Change from safe' : cashAction.type === 'expense' ? 'e.g. Milk delivery, tip out' : 'e.g. Bank drop';
        return (
          <div className="modal-back" style={{ zIndex: 99999 }} onClick={e => e.target === e.currentTarget && setCashAction(null)}>
            <div style={{ background:'var(--bg1)', border:'1px solid var(--bdr2)', borderRadius:20, width:'100%', maxWidth:420, padding:'22px 24px', boxShadow:'var(--sh3)' }}>
              <div style={{ fontSize:17, fontWeight:800, color:'var(--t1)', marginBottom:4 }}>{cashAction.title}</div>
              <div style={{ fontSize:12, color:'var(--t3)', marginBottom:18 }}>Drawer: {_mDrw.name}</div>
              <label style={{ fontSize:11, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.07em', display:'block', marginBottom:6 }}>Amount</label>
              <div style={{ position:'relative', marginBottom:14 }}>
                <span style={{ position:'absolute', left:14, top:'50%', transform:'translateY(-50%)', fontSize:22, fontWeight:700, color:'var(--t3)' }}>{currencySymbol()}</span>
                <input type="number" step="0.01" min="0" autoFocus value={cashActionAmount} onChange={e => setCashActionAmount(e.target.value)} placeholder="0.00"
                  style={{ width:'100%', padding:'14px 14px 14px 36px', fontSize:22, fontWeight:800, fontFamily:'var(--font-mono)', borderRadius:10, border:'1.5px solid var(--bdr2)', background:'var(--bg2)', color:'var(--t1)' }} />
              </div>
              <label style={{ fontSize:11, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.07em', display:'block', marginBottom:6 }}>Reason</label>
              <input type="text" value={cashActionReason} onChange={e => setCashActionReason(e.target.value)} placeholder={_placeholder}
                style={{ width:'100%', padding:'10px 12px', fontSize:14, borderRadius:10, border:'1.5px solid var(--bdr2)', background:'var(--bg2)', color:'var(--t1)', fontFamily:'inherit', marginBottom:20 }} />
              <div style={{ display:'flex', gap:8 }}>
                <button onClick={() => setCashAction(null)} style={{ flex:1, padding:'11px', borderRadius:10, background:'var(--bg3)', border:'1px solid var(--bdr)', color:'var(--t2)', fontFamily:'inherit', fontWeight:600, fontSize:13, cursor:'pointer' }}>Cancel</button>
                <button disabled={!_valid} onClick={async () => {
                  const type = cashAction.type;
                  const reason = cashActionReason.trim();
                  setCashAction(null);
                  await openCashDrawer?.({ type, amount: _amt, reason, force: true });
                  setCashActionAmount(''); setCashActionReason('');
                }}
                  style={{ flex:2, padding:'11px', borderRadius:10, background: _valid ? _btnColor : 'var(--bg4)', border:'none', color: _valid ? '#fff' : 'var(--t4)', fontFamily:'inherit', fontWeight:800, fontSize:14, cursor: _valid ? 'pointer' : 'not-allowed' }}>
                  {_valid ? `Confirm ${money(_amt)}` : 'Enter amount & reason'}
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Staff-facing waste logging → stock ledger (same path as BO Wastage) */}
      <PosWasteModal
        open={showWaste}
        onClose={() => setShowWaste(false)}
        locationId={(() => { try { return JSON.parse(localStorage.getItem('rpos-device') || 'null')?.locationId || null; } catch { return null; } })()}
        showToast={showToast}
      />

      {/* v4.6.54: explicit cash-in from menu (non-locked) */}
      {showCashIn && (() => {
        let _mDevId = null;
        try { _mDevId = JSON.parse(localStorage.getItem('rpos-device') || '{}')?.id || null; } catch {}
        const _mDrw = Array.isArray(cashDrawers) ? cashDrawers.find(d => d.deviceId === _mDevId) || null : null;
        if (!_mDrw) return null;
        return (
          <DrawerCashModal mode="in" drawer={_mDrw} locked={false} onClose={() => setShowCashIn(false)}
            onComplete={async ({ amount, denominations }) => {
              await cashInDrawer?.(_mDrw.id, { openingFloat: amount, denominations });
              await loadCurrentDrawerSession?.();
              if (typeof useStore.getState().loadCashDrawers === 'function') await useStore.getState().loadCashDrawers();
              setShowCashIn(false);
            }} />
        );
      })()}

      {/* v4.6.54: cash-out flow */}
      {showCashOut && (() => {
        let _mDevId = null;
        try { _mDevId = JSON.parse(localStorage.getItem('rpos-device') || '{}')?.id || null; } catch {}
        const _mDrw = Array.isArray(cashDrawers) ? cashDrawers.find(d => d.deviceId === _mDevId) || null : null;
        if (!_mDrw) return null;
        return (
          <DrawerCashModal mode="out" drawer={_mDrw} expectedCash={expectedForCashOut} onClose={() => setShowCashOut(false)}
            onComplete={async ({ amount, denominations, notes }) => {
              const result = await cashOutDrawer?.(_mDrw.id, { declaredCash: amount, denominations, notes });
              setShowCashOut(false);
              // Sign out ONLY when the cash-up actually landed. cashOutDrawer returns
              // { expected, declared, variance } on success and null on every failure — no open
              // session, a thrown error, mock/training mode — having already toasted the reason.
              // Signing out on a failure would swap the tree to PINScreen, which renders no Toast,
              // and the operator would never see that the drawer did NOT close, or that the
              // variance was not written to the cash ledger. They would walk away believing it was
              // done. On success the sign-out is delayed past the toast lifetime by
              // signOutAfterCashUp, so the variance figure is always read first.
              // 28 Sep 2026: the Z report prints at every successful cash up, with the drawer figures.
              if (result) {
                printShiftReportNow('Z', { expected: result.expected, declared: result.declared, variance: result.variance });
                signOutAfterCashUp?.();
              }
            }} />
        );
      })()}

      {/* ══ ORDER PANEL ════════════════════════════════════════ */}
      {/* v5.5.352 ServOS: glass material on the order panel (was solid var(--bg1)) */}
      <div style={{width:compact?300:420,minWidth:compact?260:360,maxWidth:compact?350:500,flexShrink:0,display:'flex',flexDirection:'column',background:'var(--glass-bg)',backdropFilter:'blur(22px) saturate(150%)',WebkitBackdropFilter:'blur(22px) saturate(150%)',border:'1px solid var(--glass-border)',borderRadius:22,boxShadow:'var(--glass-shadow), var(--glass-hi), var(--glass-lo)',overflow:'hidden'}}>

        {/* Context header */}
        <div style={{padding:'10px 12px 8px',borderBottom:'1px solid var(--bdr)',flexShrink:0}}>
          {activeTable ? (
            <>
            <div style={{display:'flex',alignItems:'center',gap:10}}>
              <div onClick={()=>setShowTableActions(true)} style={{width:compact?30:40,height:compact?30:40,borderRadius:activeTable.shape==='rd'?'50%':compact?7:10,background:'var(--acc-d)',border:'1.5px solid var(--acc-b)',display:'flex',alignItems:'center',justifyContent:'center',fontSize:activeTable.parentId?(compact?8:9):(compact?9:11),fontWeight:800,color:'var(--acc)',flexShrink:0,letterSpacing:'-.01em',textAlign:'center',lineHeight:1.1,cursor:'pointer'}}>
                {activeTable.label}
              </div>
              <div style={{flex:1,minWidth:0,cursor:'pointer'}} onClick={()=>setShowTableActions(true)}>
                <div style={{fontSize:compact?12:15,fontWeight:800,color:'var(--t1)',letterSpacing:'-.01em',display:'flex',alignItems:'center',gap:6}}>
                  {activeTable.label}
                  {activeTable.parentId && (
                    <span style={{fontSize:10,fontWeight:700,padding:'2px 7px',borderRadius:20,background:'var(--acc)',color:'#0b0c10'}}>Check {/-(\d+)$/.exec(String(activeTable.id))?.[1] || 2}</span>
                  )}
                  <Icon name="edit" size={11} style={{color:'var(--t4)'}} />
                </div>
                <div style={{fontSize:11,color:'var(--t3)',marginTop:1}}>
                  {session?.covers} covers · {session?.server}
                  {session?.seatedAt?<span style={{color:'var(--t4)'}}> · {Math.floor((Date.now()-session.seatedAt)/60000)}m</span>:''}
                </div>
                {/* v5.7.21 — the seated booking's money, visible from seating.
                    Prepay: the package is PAID and posts as a tender leg at
                    close. Deposit: the captured deposit applies at close. */}
                {bookingCredit.hasCredit && (
                  <div style={{fontSize:10.5,fontWeight:700,color:'var(--grn)',marginTop:2}}>
                    ✓ {bookingCredit.label} {money(bookingCredit.creditMinor/100)}
                  </div>
                )}
                {/* v5.7.23 - a prepay booking with NO captured credit seats at
                    REAL prices (the free-food gate in seatBooking); the chip
                    tells the server exactly that. */}
                {session?.booking?.prepayUnpaid && (
                  <div style={{fontSize:10.5,fontWeight:700,color:'var(--orn)',marginTop:2}}>
                    <Icon name="warn" size={11} style={{display:'inline-block',verticalAlign:'-2px',marginRight:4}} />{session.booking.packageName || 'Package'} unpaid, full prices apply
                  </div>
                )}
              </div>
              {/* v4.6.36: drawer pulse shortcut — shows the bound drawer's name */}
              {Array.isArray(staff?.permissions) && staff.permissions.includes('openDrawer') && (() => {
                const _drw = typeof myDrawer === 'function' ? myDrawer() : null;
                const _label = _drw ? _drw.name : 'Drawer';
                const _title = _drw ? `Open ${_drw.name} cash drawer` : 'No drawer bound to this device (Back Office > Devices > Cash drawers)';
                return (
                  <button
                    onClick={()=> setShowDrawerMenu(true)}
                    title={_title}
                    style={{fontSize:12,fontWeight:700,color: _drw ? 'var(--acc)' : 'var(--t4)',background:'var(--bg3)',border:`1px solid ${_drw ? 'var(--acc-b)' : 'var(--bdr)'}`,borderRadius:8,cursor:'pointer',fontFamily:'inherit',padding:'4px 10px',marginRight:8,flexShrink:0}}>
                    {_label}
                  </button>
                );
              })()}
              <button onClick={()=>setSurface('tables')} style={{fontSize:12,fontWeight:700,color:'var(--t4)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit',padding:'4px 0',flexShrink:0}}>← Floor</button>
            </div>
            {/* 30 Sep 2026: the same customer chip or Add customer button a walk in order gets (item 7) */}
            {customerRow()}
            </>
          ) : (
            <>
              {/* v4.6.36: drawer pulse shortcut — shows the bound drawer's name */}
              {Array.isArray(staff?.permissions) && staff.permissions.includes('openDrawer') && (() => {
                const _drw = typeof myDrawer === 'function' ? myDrawer() : null;
                const _label = _drw ? _drw.name : 'Drawer';
                const _title = _drw ? `Open ${_drw.name} cash drawer` : 'No drawer bound to this device (Back Office > Devices > Cash drawers)';
                return (
                  <div style={{display:'flex',justifyContent:'flex-end',marginBottom:6}}>
                    <button
                      onClick={()=> setShowDrawerMenu(true)}
                      title={_title}
                      style={{fontSize:11,fontWeight:700,color: _drw ? 'var(--acc)' : 'var(--t3)',background:'var(--bg3)',border:`1px solid ${_drw ? 'var(--acc-b)' : 'var(--bdr)'}`,borderRadius:8,cursor:'pointer',fontFamily:'inherit',padding:'3px 10px'}}>
                      {_label}
                    </button>
                  </div>
                );
              })()}
              {/* 24 Nov 2026: an order for a new check on a table. The table is named where the
                  order types sit (a check on a table is dine in, so there is no type to pick). */}
              {forNewCheck && (
                <div style={{display:'flex',alignItems:'center',gap:10,padding:'8px 10px',borderRadius:13,background:'var(--acc-d)',border:'1.5px solid var(--acc-b)'}}>
                  <Icon name="plus" size={15} stroke={2} style={{color:'var(--acc)',flexShrink:0}} />
                  <div style={{flex:1,minWidth:0}}>
                    <div style={{fontSize:compact?12:14,fontWeight:800,color:'var(--t1)'}}>New check on {forNewCheck.label}</div>
                    <div style={{fontSize:11,color:'var(--t3)',marginTop:1}}>Add items, then Send or Pay</div>
                  </div>
                  <button onClick={()=>{ cancelNewCheck(); if (!items.length) setSurface('tables'); }} style={{fontSize:12,fontWeight:700,color:'var(--t3)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit',padding:'4px 0',flexShrink:0}}>Cancel</button>
                </div>
              )}
              {/* v5.5.357 ServOS: recessed segmented track (reference .seg) — active tab raised in glass + signal-green icon */}
              {!forNewCheck && <div style={{display:'flex',gap:4,padding:4,borderRadius:13,background:'var(--inset)',border:'1px solid var(--inset-border)',marginBottom:orderType==='dine-in'?0:8}}>
                {visibleOrderTypes.map(([t,ic,l])=>{
                  const on=orderType===t;
                  const iconName=t==='dine-in'?'dinein':t==='takeaway'?'takeaway':t==='collection'?'collect':t==='delivery'?'delivery':t==='drive-thru'?'drivethru':'dinein';
                  return (
                  <button key={t} onClick={()=>handleTypeChange(t)} style={{flex:1,padding:'9px 4px',borderRadius:9,cursor:'pointer',fontFamily:'inherit',border:'none',background:on?'var(--glass-bg)':'transparent',boxShadow:on?'var(--glass-hi)':'none',color:on?'var(--t1)':'var(--t3)',fontSize:12,fontWeight:600,display:'flex',alignItems:'center',justifyContent:'center',gap:6,letterSpacing:.01,transition:'all .14s'}}>
                    <Icon name={iconName} size={15} stroke={1.8} style={{color:on?'var(--acc)':'var(--t3)'}} />{l}
                  </button>
                  );
                })}
              </div>}
              {customerRow()}
            </>
          )}
        </div>

        {/* Order label row */}
        <div style={{padding:'6px 12px 3px',display:'flex',alignItems:'center',justifyContent:'space-between',flexShrink:0}}>
          <span style={{fontSize:10,fontWeight:800,color:'var(--t4)',textTransform:'uppercase',letterSpacing:'.08em'}}>
            {activeTable?`${activeTable.label}`:forNewCheck?`New check on ${forNewCheck.label}`:walkInFlag?flagTableLabel(walkInFlag):orderTypeLabel} · {staff?.name}
          </span>
          <div style={{display:'flex',alignItems:'center',gap:6}}>
            {items.length>0&&(
              <button
                onClick={()=>setNamesOnly(n=>!n)}
                style={{fontSize:9,fontWeight:700,padding:'2px 7px',borderRadius:5,cursor:'pointer',fontFamily:'inherit',
                  border:`1px solid ${namesOnly?'var(--acc-b)':'var(--bdr)'}`,
                  background:namesOnly?'var(--acc-d)':'transparent',
                  color:namesOnly?'var(--acc)':'var(--t4)',transition:'all .12s'}}
              >≡ Names</button>
            )}
            {/* v5.5.644: on a TABLE, "Clear" now drops only the unsent draft
                (clearDraftItems) — sent items + the table session survive. It no
                longer wipes a whole occupied table's order. Walk-in carts still
                clear fully. */}
            {items.length>0&&(
              <button onClick={()=>{ if (activeTableId) { clearDraftItems(activeTableId); return; } const keep = forNewCheck?.tableId; clearWalkIn(); if (keep) startNewCheck(keep); }} style={{fontSize:11,fontWeight:700,color:'var(--t4)',cursor:'pointer',background:'none',border:'none',fontFamily:'inherit',padding:0,transition:'color .12s'}}
                onMouseEnter={e=>e.currentTarget.style.color='var(--red)'}
                onMouseLeave={e=>e.currentTarget.style.color='var(--t4)'}>Clear</button>
            )}
          </div>
        </div>

        {/* Items by course */}
        <div ref={orderListRef} style={{flex:1,overflowY:'auto',padding:'4px 10px'}}>

          {/* Empty state */}
          {items.length===0&&(
            <div style={{display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',padding:compact?'16px 12px':'52px 20px',textAlign:'center'}}>
              <div style={{width:compact?36:56,height:compact?36:56,borderRadius:compact?10:16,background:'var(--bg3)',border:'1px solid var(--bdr)',display:'flex',alignItems:'center',justifyContent:'center',marginBottom:compact?8:14,opacity:.6,color:'var(--t3)'}}><Icon name="receipt" size={compact?20:28} /></div>
              <div style={{fontSize:14,fontWeight:700,color:'var(--t3)',marginBottom:4}}>Order is empty</div>
              <div style={{fontSize:12,color:'var(--t4)'}}>Tap items from the menu →</div>
            </div>
          )}

          {/* 5.12.123: each Combo is one block (its line, its picks under it). It is removed, voided,
              seated and discounted as one; a pick keeps only its own options, note and course. */}
          {comboBlocks.map(block => (
            <ComboOrderBlock key={block.comboId} block={block} namesOnly={namesOnly} hideCourses={hideCourses} compact={compact}
              flash={flashLineUid===block.parent.uid || block.picks.some(p => p.uid===flashLineUid)}
              orderType={orderType} covers={covers} seatList={seatList}
              canChange={pickCanChange}
              onRemove={()=>removeCombo(block.comboId)}
              onVoid={()=>setVoidTarget({type:'item',item:block.parent})}
              onDuplicate={()=>{ const r=duplicateCombo(block.comboId); if(r?.ok) showToast(`${block.parent.name} added again`,'success'); }}
              onSeat={s=>updateItemSeat(block.parent.uid,s)}
              onRemoveDiscount={()=>removeItemDiscount(activeTableId,block.parent.uid)}
              onChangePick={openPickOptions}
              onPickNote={(line,n)=>updateItemNote(line.uid,n)}
              onPickCourse={(line,c)=>updateItemCourse(line.uid,c)}
            />
          ))}

          {courseNums.map(courseNum=>{
            const cc=COURSE_COLORS[courseNum]||COURSE_COLORS[1];
            const isFired=firedCourses.includes(courseNum)||courseNum===0;
            const canFire=hasSent&&!isFired&&courseNum>1&&(firedCourses.includes(courseNum-1)||firedCourses.includes(1));
            return(
              <div key={courseNum} style={{marginBottom:8}}>
                {!hideCourses && allCourseNums.length>1&&(
                  <div style={{display:'flex',alignItems:'center',gap:8,marginBottom:5,marginTop:3}}>
                    <div style={{height:1,flex:1,background:'var(--bdr)'}}/>
                    <div style={{display:'flex',alignItems:'center',gap:5}}>
                      <span style={{fontSize:10,fontWeight:800,padding:'2px 8px',borderRadius:20,background:isFired?'var(--grn-d)':cc.bg,border:`1px solid ${isFired?'var(--grn-b)':cc.color+'44'}`,color:isFired?'var(--grn)':cc.color,letterSpacing:.03}}>{isFired?'✓ ':''}{cc.label}</span>
                      {canFire&&<button onClick={()=>fireCourse(courseNum)} style={{fontSize:10,fontWeight:800,padding:'2px 10px',borderRadius:20,background:'var(--acc)',color:'#0b0c10',border:'none',cursor:'pointer',fontFamily:'inherit',display:'inline-flex',alignItems:'center',gap:4}}><Icon name="fire" size={11}/>Fire</button>}
                    </div>
                    <div style={{height:1,flex:1,background:'var(--bdr)'}}/>
                  </div>
                )}
                {/* No onDiscount: OrderItem renders no per-line discount control, and the
                    handler that used to sit here called a setDiscountTarget that never existed
                    in this component. Line discounts are applied from the Discount button →
                    "Selected items" (DiscountModal, scope 'items' → addItemDiscount). */}
                {byCourse[courseNum].map(item=>(
                  <OrderItem key={item.uid} item={item} covers={covers} orderType={orderType} seatList={seatList} namesOnly={namesOnly}
                    hideCourses={hideCourses}
                    flash={flashLineUid===item.uid}
                    onQty={d=>updateItemQty(item.uid,d)}
                    onRemove={()=>removeItem(item.uid)}
                    onNote={n=>updateItemNote(item.uid,n)}
                    onSeat={s=>updateItemSeat(item.uid,s)}
                    onCourse={c=>updateItemCourse(item.uid,c)}
                    onVoid={()=>setVoidTarget({type:'item',item})}
                    onRemoveDiscount={()=>removeItemDiscount(activeTableId,item.uid)}
                    onConfigure={lineNeedsOptions(item) ? ()=>openLineOptions(item) : null}
                  />
                ))}
              </div>
            );
          })}
        </div>

        {/* Order note */}
        {items.length>0&&(
          <div style={{padding:'5px 10px 0',flexShrink:0}}>
            <textarea value={orderNote} onChange={e=>setOrderNote(e.target.value)} placeholder="Order note for kitchen…" rows={orderNote?2:1}
              style={{width:'100%',background:'var(--bg3)',border:'1.5px solid var(--bdr)',borderRadius:10,padding:'7px 11px',color:'var(--t1)',fontSize:12,fontFamily:'inherit',resize:'none',outline:'none',lineHeight:1.5,display:'block',transition:'border-color .15s'}}
              onFocus={e=>e.target.style.borderColor='var(--acc-b)'}
              onBlur={e=>e.target.style.borderColor='var(--bdr)'}/>
          </div>
        )}

        {/* Footer — totals + actions */}
        <div style={{flexShrink:0,borderTop:'1px solid var(--bdr)',background:'var(--bg2)'}}>
          {items.length>0&&(
            <>
              {/* Totals */}
              <div style={{padding:'10px 12px 6px'}}>
                <div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'var(--t3)',marginBottom:3}}>
                  <span>{itemCount} item{itemCount!==1?'s':''}</span>
                  <span style={{fontFamily:'var(--font-mono)'}}>{money(subtotal)}</span>
                </div>
                {/* Auto-discount promos (BOGO / bundle / scheduled) — one line each, tagged AUTO */}
                {autoDiscounts.map((ad,i)=>(
                  <div key={ad.id||i} style={{display:'flex',justifyContent:'space-between',alignItems:'center',fontSize:12,color:'var(--grn)',marginBottom:3}}>
                    <span style={{display:'flex',alignItems:'center',gap:5,minWidth:0}}>
                      <span style={{fontSize:9,fontWeight:800,letterSpacing:'.04em',color:'var(--grn)',border:'1px solid var(--grn-b)',background:'var(--grn-d)',borderRadius:4,padding:'0 4px',flexShrink:0}}>AUTO</span>
                      <span style={{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{ad.label}</span>
                    </span>
                    <span style={{fontFamily:'var(--font-mono)',flexShrink:0}}>−{money(ad.value)}</span>
                  </div>
                ))}
                {/* 5.12.274: the customer's segment discount, shown like the automatic discounts above */}
                {segAmount>0&&(
                  <div data-segment-discount style={{display:'flex',justifyContent:'space-between',alignItems:'center',fontSize:12,color:'var(--grn)',marginBottom:3}}>
                    <span style={{display:'flex',alignItems:'center',gap:5,minWidth:0}}>
                      <span style={{fontSize:9,fontWeight:800,letterSpacing:'.04em',color:'var(--grn)',border:'1px solid var(--grn-b)',background:'var(--grn-d)',borderRadius:4,padding:'0 4px',flexShrink:0}}>AUTO</span>
                      <span style={{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{segPromo.label}</span>
                    </span>
                    <span style={{fontFamily:'var(--font-mono)',flexShrink:0}}>−{money(segAmount)}</span>
                  </div>
                )}
                {manualCheckDiscount>0&&<div style={{display:'flex',justifyContent:'space-between',fontSize:12,color:'var(--grn)',marginBottom:3}}>
                  <span>Discount</span><span style={{fontFamily:'var(--font-mono)'}}>−{money(manualCheckDiscount)}</span>
                </div>}
                {/* Service charge — only dine-in, from device profile, tap to remove/restore */}
                {serviceChargeApplicable && (
                  serviceChargeWaived ? (
                    // Waived — show restore option
                    <div onClick={toggleServiceCharge} style={{display:'flex',justifyContent:'space-between',alignItems:'center',fontSize:11,color:'var(--t4)',marginBottom:3,cursor:'pointer',padding:'2px 0'}}>
                      <span style={{display:'flex',alignItems:'center',gap:4}}>
                        <span style={{fontSize:10,color:'var(--grn)',fontWeight:700,border:'1px solid var(--grn-b)',background:'var(--grn-d)',borderRadius:4,padding:'1px 5px'}}>+</span>
                        <span style={{textDecoration:'line-through',color:'var(--t4)'}}>Service charge removed</span>
                      </span>
                      <span style={{color:'var(--grn)',fontSize:10,fontWeight:600}}>Restore</span>
                    </div>
                  ) : service > 0 ? (
                    // Active — show with remove button
                    <div onClick={toggleServiceCharge} style={{display:'flex',justifyContent:'space-between',alignItems:'center',fontSize:12,color:'var(--t3)',marginBottom:3,cursor:'pointer',padding:'2px 0',borderRadius:6}}
                      onMouseEnter={e=>{e.currentTarget.style.background='var(--bg3)';e.currentTarget.style.padding='2px 4px';}}
                      onMouseLeave={e=>{e.currentTarget.style.background='';e.currentTarget.style.padding='2px 0';}}>
                      <span>{(() => { const sc = deviceConfig?.serviceCharge; const pct = sc?.rate ?? 12.5; return sc?.applyTo==='minCovers' ? `Service (${pct}%, ${sc.minCovers}+ cvr)` : `Service (${pct}%)`; })()} <span style={{fontSize:10,color:'var(--t4)',marginLeft:4}}>tap to remove</span></span>
                      <span style={{fontFamily:'var(--font-mono)'}}>{money(service)}</span>
                    </div>
                  ) : null
                )}
                {/* v5.5.646: delivery surcharge (Uber Direct) — delivery orders only */}
                {orderType === 'delivery' && deliveryQuote && (
                  deliveryQuote.available ? (
                    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',fontSize:12,color:'var(--t3)',marginBottom:3,padding:'2px 0'}}>
                      <span>Delivery{deliveryQuote.freeDelivery ? ' (free)' : ''}{deliveryQuote.etaMinutes != null ? ` · ~${deliveryQuote.etaMinutes} min` : ''}{deliveryQuote.fallback ? ' · est.' : ''}</span>
                      <span style={{fontFamily:'var(--font-mono)'}}>{money(deliveryFee)}</span>
                    </div>
                  ) : (
                    <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',fontSize:11,color:'var(--red)',marginBottom:3,padding:'2px 0'}}>
                      <span>Delivery unavailable{deliveryQuote.reason === 'out_of_radius' ? ' — out of range' : deliveryQuote.reason === 'out_of_coverage' ? ' — outside courier area' : deliveryQuote.reason === 'not_configured' ? ' — not set up' : deliveryQuote.reason === 'disabled' ? '' : ''}</span>
                      <span style={{fontSize:10,color:'var(--t4)'}}>offer {activeWord('collection')}</span>
                    </div>
                  )
                )}
                {orderType === 'delivery' && deliveryQuote?.available && deliveryQuote.belowMinimum && (
                  <div style={{fontSize:11,color:'var(--red)',marginBottom:3,padding:'2px 0'}}>
                    Below the {deliveryQuote.minOrderMinor != null ? money(deliveryQuote.minOrderMinor/100) : ''} delivery minimum
                  </div>
                )}
                {/* Tax breakdown — shown below service charge (memoized v5.5.890) */}
                {footerTaxBreakdown?.breakdown?.length > 0 && footerTaxBreakdown.breakdown.filter(b => b.tax >= 0).map((b, i) => {
                  // v5.7.31: per-RATE prefix — on a mixed check only the exclusive lines are added to the total below; inclusive VAT stays "incl."
                  // v5.7.34: rate-null guard — per-unit lines (rate: null) are added-on, render name + amount with no percent
                  const label = breakdownIsExclusive(b) ? `+ ${breakdownLabel(b, 1)}` : `incl. ${breakdownLabel(b, 1)}`;
                  return (
                    <div key={b.rate?.id ?? `pu-${i}`} style={{display:'flex',justifyContent:'space-between',fontSize:11,color:'var(--t4)',marginBottom:2}}>
                      <span>{label}</span>
                      <span style={{fontFamily:'var(--font-mono)'}}>{money(b.tax)}</span>
                    </div>
                  );
                })}
                {/* 16 Oct 2026 (review): with nothing rung in yet there is nothing to take the credit
                    off, so only the Total row shows (never "−£0.00"). */}
                {bookingCredit.hasCredit && items.length > 0 ? (
                  <>
                    <div style={{display:'flex',justifyContent:'space-between',fontSize:13,fontWeight:700,color:'var(--t2)',marginTop:8,paddingTop:8,borderTop:'1px solid var(--bdr)'}}>
                      <span>Total</span>
                      <span style={{fontFamily:'var(--font-mono)'}}>{money(dueTotal)}</span>
                    </div>
                    <div style={{display:'flex',justifyContent:'space-between',fontSize:13,fontWeight:700,color:'var(--grn)',marginTop:3}}>
                      <span>✓ {bookingCredit.label}{bookingCredit.surplusMinor > 0 && (
                        <span style={{color:'var(--t3)',fontWeight:500}}> (of {money(bookingCredit.creditMinor/100)} paid, the rest stays on the booking)</span>
                      )}</span>
                      <span style={{fontFamily:'var(--font-mono)'}}>−{money(bookingCredit.appliedMinor/100)}</span>
                    </div>
                    <div style={{display:'flex',justifyContent:'space-between',fontSize:22,fontWeight:800,marginTop:6}}>
                      <span>To pay</span>
                      <span style={{color:'var(--acc)',fontFamily:'var(--font-mono)',letterSpacing:'-.01em'}}>{money(bookingCredit.balanceMinor/100)}</span>
                    </div>
                  </>
                ) : (
                <div style={{display:'flex',justifyContent:'space-between',fontSize:22,fontWeight:800,marginTop:8,paddingTop:8,borderTop:'1px solid var(--bdr)'}}>
                  <span>Total</span>
                  <span style={{color:'var(--acc)',fontFamily:'var(--font-mono)',letterSpacing:'-.01em'}}>{money(dueTotal)}</span>
                </div>
                )}
              </div>

              {/* Check discounts */}
              {(()=>{
                const checkDiscounts=activeTableId?(tables.find(t=>t.id===activeTableId)?.session?.discounts||[]):(useStore.getState().walkInOrder?.discounts||[]);
                // v5.11.81: never more than the bill (an amount bigger than the bill shows what it takes off)
                // v5.11.118: a percent discount is of the lines it can touch (never a gift card line)
                const shownDisc=shownCheckDiscounts(checkDiscounts, linesAfterItemDiscounts(items));
                return checkDiscounts.length>0?(
                  <div style={{padding:'0 12px 4px'}}>
                    {checkDiscounts.map((d,di)=>(
                      <div key={d.id} style={{display:'flex',alignItems:'center',justifyContent:'space-between',fontSize:11,color:'var(--grn)',marginBottom:2}}>
                        <span style={{display:'inline-flex',alignItems:'center',gap:5}}><Icon name="tag" size={12}/>{d.label}</span>
                        <div style={{display:'flex',alignItems:'center',gap:8}}>
                          {/* 19 Oct 2026 (v5.11.78): what the bill takes off NOW (a percent of the live lines), never the figure frozen when it was applied */}
                          <span style={{fontFamily:'var(--font-mono)'}}>−{money(shownDisc[di])}</span>
                          <button onClick={()=>activeTableId?removeCheckDiscount(activeTableId,d.id):removeWalkInDiscount(d.id)} style={{fontSize:11,color:'var(--t4)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit'}}>✕</button>
                        </div>
                      </div>
                    ))}
                  </div>
                ):null;
              })()}

              {/* v5.11.78 round 1: an order opened from Orders that its customer placed with a promo. The promo
                  comes off at checkout as the promo credit it was (lib/orderPlacedFrom.js), so say so here. */}
              {!activeTableId && walkInOrder?.placedPromo?.alreadyRedeemed && walkInOrder.placedPromo.orderRef === walkInOrder.ref && (
                <div style={{padding:'0 12px 4px',display:'flex',alignItems:'center',justifyContent:'space-between',fontSize:11,color:'var(--grn)'}}>
                  <span style={{display:'inline-flex',alignItems:'center',gap:5}}><Icon name="tag" size={12}/>{walkInOrder.placedPromo.label || walkInOrder.placedPromo.code} · used when ordered, taken off at checkout</span>
                  <span style={{fontFamily:'var(--font-mono)'}}>−{money(walkInOrder.placedPromo.amount)}</span>
                </div>
              )}

              {/* Fire course banner — v4.5.1 gated by deviceConfig.hiddenFeatures.courses */}
              {!hideCourses && hasSent&&nextToFire&&(
                <div style={{margin:'4px 10px 0',padding:'8px 12px',background:'rgba(232,160,32,.1)',border:'1px solid rgba(232,160,32,.25)',borderRadius:10,display:'flex',alignItems:'center',justifyContent:'space-between'}}>
                  <span style={{fontSize:12,color:'var(--acc)',fontWeight:700}}>{COURSE_COLORS[nextToFire]?.label} ready to fire</span>
                  <button onClick={()=>fireCourse(nextToFire)} style={{fontSize:12,fontWeight:800,padding:'4px 12px',borderRadius:8,background:'var(--acc)',color:'#0b0c10',border:'none',cursor:'pointer',fontFamily:'inherit',display:'inline-flex',alignItems:'center',gap:5}}><Icon name="fire" size={12}/>Fire</button>
                </div>
              )}

              {/* Action row */}
              <div style={{padding:'6px 10px 4px',display:'flex',gap:4,flexWrap:'wrap'}}>
                <button onClick={()=>setShowReview(true)} style={{flex:1,height:32,borderRadius:9,cursor:'pointer',fontFamily:'inherit',background:'var(--bg3)',border:'1px solid var(--bdr)',color:'var(--t3)',fontSize:11,fontWeight:700,minWidth:60,display:'inline-flex',alignItems:'center',justifyContent:'center',gap:5}}><Icon name="orders" size={13}/>Review</button>
                <button onClick={()=>setShowDiscount(true)} style={{flex:1,height:32,borderRadius:9,cursor:'pointer',fontFamily:'inherit',background:'var(--bg3)',border:'1px solid var(--bdr)',color:'var(--t3)',fontSize:11,fontWeight:700,minWidth:60,display:'inline-flex',alignItems:'center',justifyContent:'center',gap:5}}><Icon name="tag" size={13}/>Discount</button>
                <button onClick={()=>setShowReceipt(true)} style={{flex:1,height:32,borderRadius:9,cursor:'pointer',fontFamily:'inherit',background:'var(--bg3)',border:'1px solid var(--bdr)',color:'var(--t3)',fontSize:11,fontWeight:700,minWidth:60,display:'inline-flex',alignItems:'center',justifyContent:'center',gap:5}}><Icon name="print" size={13}/>Print</button>
                {hasSent&&<button onClick={()=>setShowReprint(true)} style={{flex:1,height:32,borderRadius:9,cursor:'pointer',fontFamily:'inherit',background:'var(--bg3)',border:'1px solid var(--bdr)',color:'var(--t3)',fontSize:11,fontWeight:700,minWidth:60}}>↻ Reprint</button>}
                {orderCanVoid&&<button onClick={()=>setVoidTarget({type:'check',items:items.filter(i=>!i.voided)})} style={{flex:1,height:32,borderRadius:9,cursor:'pointer',fontFamily:'inherit',background:'var(--red-d)',border:'1px solid var(--red-b)',color:'var(--red)',fontSize:11,fontWeight:700,minWidth:60}}>⊘ Void</button>}
              </div>
            </>
          )}

          {/* Send / Pay */}
          <div style={{padding:'6px 10px 12px',display:'flex',gap:6}}>
            <button onClick={()=>setShowCustom(true)} title="Custom item" style={{width:40,height:40,borderRadius:11,border:'1px solid var(--bdr2)',background:'var(--bg3)',color:'var(--t3)',cursor:'pointer',fontFamily:'inherit',fontSize:20,flexShrink:0,transition:'all .14s'}}
              onMouseEnter={e=>{e.currentTarget.style.borderColor='var(--bdr3)';e.currentTarget.style.color='var(--t2)';}}
              onMouseLeave={e=>{e.currentTarget.style.borderColor='var(--bdr2)';e.currentTarget.style.color='var(--t3)';}}>+</button>
            {/* v5.11.120: the sell gift card button moved to the left bar (App.jsx NAV 'gift'); it opens the picker through store.giftSaleRequest */}
            {activeTableId ? (() => {
              // Table mode: one button — label depends on state
              // No items → Save (hold table)
              // Items exist, not all sent → Save & Send
              // All items already sent → Save
              const hasUnsent = items.some(i => !i.voided && !i.sentAt);
              const label = items.length === 0 ? 'Save' : hasUnsent ? 'Save & Send →' : 'Save';
              const isActive = items.length > 0 && hasUnsent;
              return (
                <button className="btn btn-ghost"
                  style={{flex:1,height:compact?34:40,fontSize:compact?12:13,fontWeight:700,letterSpacing:.01,
                    ...(isActive ? {borderColor:'var(--acc-b)',color:'var(--acc)'} : {})}}
                  onClick={isActive ? handleSend : handleSave}>
                  {label}
                </button>
              );
            })() : (
              // Walk-in mode: Send only
              <button className="btn btn-ghost" style={{flex:1,height:compact?34:40,opacity:items.length===0?.3:1,fontSize:compact?12:13,fontWeight:700,letterSpacing:.01}} onClick={handleSend}>
                Send →
              </button>
            )}
            <button className="btn btn-acc" style={{flex:1.4,height:compact?34:40,opacity:items.length===0?.3:1,fontSize:compact?12:14,fontWeight:800,letterSpacing:.01}} onClick={()=>{
              if (!items.length) return;
              // v5.5.657: delivery gates — can't take payment for an undeliverable address or
              // an order below the delivery minimum.
              if (orderType === 'delivery' && deliveryQuote) {
                if (!deliveryQuote.available) { showToast(activeText('Delivery unavailable for this address — switch to [[collection]] or [[takeaway]].'), 'error'); return; }
                if (deliveryQuote.belowMinimum) { showToast(`Minimum delivery order is ${deliveryQuote.minOrderMinor != null ? money(deliveryQuote.minOrderMinor/100) : 'higher'} — add more items or change the order type.`, 'error'); return; }
              }
              openCheckout();   // 30 Sep 2026: flag number (when the profile asks), allergen gate, checkout
            }}>
              {items.length>0
                ? (bookingCredit.hasCredit && bookingCredit.balanceMinor === 0 ? 'Close check' : `Pay ${money(bookingCredit.hasCredit ? bookingCredit.balanceMinor/100 : dueTotal)}`)
                : 'Pay'}
            </button>
          </div>
        </div>
      </div>

      {/* ══ CATEGORY NAV ══════════════════════════════════════════ */}
      {/* v5.5.352 ServOS: glass material on the category column */}
      <div style={{width:'var(--cat)',flexShrink:0,background:'var(--glass-bg)',backdropFilter:'blur(22px) saturate(150%)',WebkitBackdropFilter:'blur(22px) saturate(150%)',border:'1px solid var(--glass-border)',borderRadius:22,boxShadow:'var(--glass-shadow), var(--glass-hi), var(--glass-lo)',display:'flex',flexDirection:'column',overflow:'hidden'}}>
        <div style={{padding:'12px 10px 8px',borderBottom:'1px solid var(--bdr)',flexShrink:0}}>
          <div style={{fontSize:9,fontWeight:800,color:'var(--t4)',textTransform:'uppercase',letterSpacing:'.12em',paddingLeft:2}}>Menu</div>
        </div>
        <div style={{flex:1,overflowY:'auto',padding:compact?'4px':'6px 7px'}}>
          {/* Quick screen always first */}
          {[{ id:'quick', label:'Quick', icon:'bolt', color:'var(--acc)' }].concat(
            // v4.7.6: cat is in this menu if its primary menu_id matches OR it's joined via menu_category_links
          sortCategoriesForMenu(menuCategories.filter(c => !c.parentId && !c.isSpecial && !optionOnlyCats.has(c.id) && categoryVisibleInMenu(c, deviceMenuId, _linkedCatIdsForDeviceMenu)), menuById(menus, deviceMenuId))
          ).map(c => {
            const isActive = cat === c.id && !search;
            const color = c.color || 'var(--acc)';
            const subIds = menuCategories.filter(s => s.parentId === c.id).map(s => s.id);
            // v5.5.890: one-pass memoized counts (was a full MENU_ITEMS.filter per category per render)
            const count = c.id === 'quick'
              ? quickItems.length
              : (directCountByCat.get(c.id) || 0) + subIds.reduce((s, id) => s + (directCountByCat.get(id) || 0), 0);
            const hasSubcats = subIds.length > 0;
            // Picking a category means "I want to serve somebody", so it comes back from
            // History, Deliveries or whatever else is on the panel (Peter, 21 Sep 2026).
            // Nothing happens when the menu is already showing.
            // 5.12.33 (Peter, 2 Nov 2026): it also closes an open options or sizes screen
            // (InlineItemFlow) and a pre order line being edited, so the category's products
            // show at once. The flow stayed open and hid the grid.
            // 5.12.123: the same for a Combo being built and a pick being changed.
            return (
              <button key={c.id} onClick={() => { setCat(c.id); setSearch(''); setRightTab('menu'); setModalItem(null); setEditLine(null); setComboItem(null); setEditPick(null); }} className="cat-btn" style={{
                marginBottom:3, gap:10,
                background:isActive?`${color}1f`:'transparent',
                borderColor:isActive?`${color}66`:'transparent',
                boxShadow:isActive?'var(--glass-hi)':'none',
              }}>
                {/* v5.5.358 ServOS: colour-tinted icon chip (reference .cat .ci) replaces the thin stripe */}
                <div style={{width:compact?30:34,height:compact?30:34,borderRadius:9,flexShrink:0,display:'flex',alignItems:'center',justifyContent:'center',background:`${color}24`,border:`1px solid ${color}40`,color:color}}>
                  <EmojiIcon value={c.icon} fallback="utensils" size={compact?15:17} />
                </div>
                <div style={{flex:1,minWidth:0}}>
                  <div style={{display:'flex',alignItems:'center',gap:6}}>
                    {/* v5.7.38: word-boundary wrapping — slashBreak() + overflowWrap (last resort) replace wordBreak, which snapped "Burgers/Sandwiches" mid word */}
                    <span style={{fontSize:13,fontWeight:600,color:isActive?color:'var(--t1)',letterSpacing:'-.01em',overflow:'hidden',display:'-webkit-box',WebkitLineClamp:2,WebkitBoxOrient:'vertical',lineHeight:1.2,overflowWrap:'break-word',hyphens:'none'}}>{slashBreak(c.label)}</span>
                    {hasSubcats && <span style={{fontSize:8,color:'var(--t4)',flexShrink:0}}>▾</span>}
                  </div>
                  <div style={{fontSize:9,fontFamily:'var(--font-mono)',color:'var(--t4)',marginTop:2,letterSpacing:'.06em'}}>{count} items</div>
                </div>
                {isActive && <div style={{width:6,height:6,borderRadius:'50%',background:color,flexShrink:0,boxShadow:`0 0 6px ${color}`}}/>}
              </button>
            );
          })}
        </div>
        <div style={{padding:'8px 7px 10px',borderTop:'1px solid var(--bdr)'}}>
          {/* 5.12.33 (Peter, 2 Nov 2026, iPad: "clicking on the allergen filter doesnt turn the
              button red"): the button only went red once an allergen was ticked; a tap that opened
              the list looked like nothing happened. Open with nothing ticked is now the accent
              colour, red stays for "a filter is on". */}
          <button onClick={()=>setShowAllergens(s=>!s)} aria-pressed={showAllergens} style={{
            width:'100%',padding:'9px 10px',borderRadius:10,cursor:'pointer',fontFamily:'inherit',
            display:'flex',alignItems:'center',gap:7,
            background:allergens.length>0?'var(--red-d)':showAllergens?'var(--acc-d, var(--bg3))':'var(--bg3)',
            border:`1.5px solid ${allergens.length>0?'var(--red-b)':showAllergens?'var(--acc)':'var(--bdr)'}`,
            color:allergens.length>0?'var(--red)':showAllergens?'var(--acc)':'var(--t3)',fontSize:11,fontWeight:700,
            transition:'all .14s',
          }}>
            <Icon name="warn" size={15} />
            <span style={{flex:1,textAlign:'left'}}>
              {allergens.length>0?`${allergens.length} filter${allergens.length>1?'s':''} active`:'Allergen filter'}
            </span>
            {allergens.length>0&&<div style={{width:7,height:7,borderRadius:'50%',background:'var(--red)',animation:'pulse 1.5s ease-in-out infinite'}}/>}
          </button>
        </div>
      </div>

      {/* ══ PRODUCT GRID / ORDERS HUB ═════════════════════════════ */}
      <div style={{flex:1,display:'flex',flexDirection:'column',overflow:'hidden',minWidth:0,background:'var(--glass-bg)',backdropFilter:'blur(22px) saturate(150%)',WebkitBackdropFilter:'blur(22px) saturate(150%)',border:'1px solid var(--glass-border)',borderRadius:22,boxShadow:'var(--glass-shadow), var(--glass-hi), var(--glass-lo)'}}>

        {/* Tab bar */}
        <div style={{padding:'0 14px',borderBottom:'1px solid var(--glass-border)',background:'transparent',flexShrink:0,display:'flex',alignItems:'center',gap:0}}>
          {/* v5.5.927: Waste sits IN the tab bar next to Deliveries. It was buried inside
              the cash-drawer menu — staff could not find it, and a waste button nobody can
              find is a waste ledger that lies. It opens the modal rather than switching
              tabs: recording waste is an action, not a place. */}
          {[['menu','Menu'],['history','History'],['deliveries','Deliveries'],['waste','Waste']].map(([t,l])=>{
            const isActive = rightTab===t;
            const badge = t==='orders' ? orderQueue.filter(o=>o.status!=='collected').length : 0;
            return (
              <button key={t} onClick={()=>{ if(t==='waste'){ setShowWaste(true); return; } setRightTab(t); }} style={{
                padding:'11px 16px',cursor:'pointer',fontFamily:'inherit',border:'none',
                borderBottom:`2px solid ${isActive?'var(--acc)':'transparent'}`,
                background:'transparent',
                color:isActive?'var(--acc)':'var(--t3)',
                fontSize:compact?11:13,fontWeight:isActive?700:500,
                display:'flex',alignItems:'center',gap:6,
                transition:'all .12s',
              }}>
                {l}
                {badge>0&&<span style={{background:'var(--acc)',color:'#0e0f14',borderRadius:20,padding:'1px 7px',fontSize:10,fontWeight:800}}>{badge}</span>}
              </button>
            );
          })}
          {/* Send / Pay always in tab bar */}
          <div style={{marginLeft:'auto',display:'flex',gap:6,alignItems:'center',padding:'6px 0'}}>
            {rightTab==='menu'&&(
              <div style={{position:'relative',maxWidth:200}}>
                <Icon name="search" size={14} style={{position:'absolute',left:11,top:'50%',transform:'translateY(-50%)',color:'var(--t3)'}} />
                <input className="input" placeholder="Search…" value={search} onChange={e=>setSearch(e.target.value)} style={{paddingLeft:32,height:32,fontSize:12,width:180}}/>
                {search&&<button onClick={()=>setSearch('')} style={{position:'absolute',right:9,top:'50%',transform:'translateY(-50%)',background:'none',border:'none',color:'var(--t3)',cursor:'pointer',fontSize:15,lineHeight:1}}>×</button>}
              </div>
            )}
          </div>
        </div>

        {/* ── Menu tab ── */}
        {/* v5.7.27: SAME InlineItemFlow in EDIT mode — reconfigure an existing
            pre-order line (choose cooking temp etc.). Confirm replaces the
            line's mods/variant/notes in place; the line's base price (0.00 on
            prepay packages) is untouched and modifier prices add on top. */}
        {/* 5.12.123: a Combo with steps is built here, in the same centre panel frame (ComboFlow).
            The store has the last word on every rule (addCombo): it adds every line or none. */}
        {comboItem && (
          /* Kept mounted while another tab (History, Deliveries) is looked at, so the picks made so far are not lost. */
          <div style={{flex:1, overflow:'hidden', display: rightTab==='menu' ? undefined : 'none'}}>
            <ComboFlow
              key={`combo-${comboItem.id}`}
              item={comboItem}
              menuItems={MENU_ITEMS}
              activeAllergens={allergens}
              onAdd={(picks)=>{ const r=addCombo(comboItem, picks); if(r.ok){ setComboItem(null); showToast(`${comboItem.menuName||comboItem.name} added`,'success'); } }}
              onCancel={()=>setComboItem(null)}
            />
          </div>
        )}
        {/* 5.12.123: Change on a pick of a Combo already on the order: the product's own option flow,
            opened with what the pick already has. Its price follows its own rule (configureComboPick). */}
        {!comboItem && editPick && rightTab==='menu' && (() => {
          const st = useStore.getState();
          const line = items.find(i => i.uid === editPick.uid);
          const comboRow = line ? rawItems.find(r => r.id === items.find(i => i.comboId === line.comboId && i.comboRole === 'parent')?.itemId) : null;
          const held = line ? unitsUsed([{ itemId: line.itemId, mods: line.mods }], { rowsById: new Map(rawItems.map(r => [r.id, r])) }) : null;
          const ctx = line ? st.comboContext(comboRow || null, { giveBack: held }) : null;
          const setup = line && isComboPick(line) ? pickFlowSetup({
            // The line's note is the truth (the Note button writes the line): the flow opens with it.
            entryId: line.comboEntryId ?? line.itemId, itemId: line.itemId, answers: answersWithNote(line.optionAnswers, line.notes),
            step: stepForLine(line, comboRow), ctx, picks: [], menuItems: MENU_ITEMS,
            priceOf: (row) => getItemPrice(row, orderType, deviceMenuId), money,
          }) : null;
          if (!setup) return (
            <div style={{flex:1,display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:14,padding:24}}>
              <div style={{fontSize:14,fontWeight:700,color:'var(--t2)',textAlign:'center'}}>That pick cannot be changed any more.</div>
              <button className="btn btn-ghost" style={{height:44,padding:'0 20px'}} onClick={()=>setEditPick(null)}>Back to the menu</button>
            </div>
          );
          return (
            <div style={{flex:1, overflow:'hidden'}}>
              <InlineItemFlow
                key={`pick-${editPick.uid}`}
                item={setup.flowItem}
                menuItems={setup.flowMenu}
                activeAllergens={allergens}
                mode="edit"
                lockedQty={1}
                basePriceOf={setup.baseOf}
                sizePriceWords={setup.sizeWords}
                initialAnswers={setup.answers}
                stockGiveBack={held}
                onConfirm={(target,mods,cfg,opts)=>{
                  const row = rawItems.find(r => r.id === target.id) || target;
                  const ok = configureComboPick(editPick.uid, { target: row, mods, notes: opts.notes, answers: opts.answers || null });
                  setEditPick(null);
                  if (ok) showToast('Pick changed', 'success');
                }}
                onCancel={()=>setEditPick(null)}
              />
            </div>
          );
        })()}
        {!comboItem && !editPick && editLine && rightTab==='menu' && (
          <div style={{flex:1, overflow:'hidden'}}>
            <InlineItemFlow
              key={`edit-${editLine.uid}`}
              item={editLine.menuItem}
              menuItems={MENU_ITEMS}
              activeAllergens={allergens}
              mode="edit"
              basePriceOverride={editLine.basePrice}
              lockedQty={editLine.qty}
              onConfirm={(item,mods,cfg,opts)=>{
                const variantName = item.id !== editLine.menuItem.id ? (item.menuName || item.name || null) : null;
                configureLineOptions(editLine.uid, { mods, notes: opts.notes, variantName });
                setEditLine(null);
                showToast('Options set', 'success');
              }}
              onCancel={()=>setEditLine(null)}
            />
          </div>
        )}
        {/* InlineItemFlow: variants/modifiers shown inline. Pizza uses modal overlay instead. */}
        {!comboItem && !editPick && !editLine && modalItem && modalItem.type !== 'pizza' && rightTab==='menu' && (
          <div style={{flex:1, overflow:'hidden'}}>
            <InlineItemFlow
              key={modalItem.id}
              item={modalItem}
              menuItems={MENU_ITEMS}
              activeAllergens={allergens}
              onConfirm={(item,mods,cfg,opts)=>{ const line=addItem(item,mods,cfg,opts); setModalItem(null); if(line)showToast(`${opts.displayName||item.name} added`,'success'); }}
              onCancel={()=>setModalItem(null)}
            />
          </div>
        )}
        {!comboItem && !editPick && !editLine && (!modalItem || modalItem.type === 'pizza') && rightTab==='menu'&&(
          <>
            {showAllergens&&(
              <div style={{padding:'8px 14px',borderBottom:'1px solid var(--bdr)',background:'var(--bg1)',flexShrink:0}}>
                <div style={{display:'flex',gap:4,flexWrap:'wrap'}}>
                  {allergens.length>0&&<button onClick={clearAllergens} style={{padding:'3px 10px',borderRadius:20,fontSize:11,fontWeight:600,background:'var(--bg3)',border:'1px solid var(--bdr2)',color:'var(--t2)',cursor:'pointer',fontFamily:'inherit'}}>Clear all</button>}
                  {ALLERGENS.map(a=>{const on=allergens.includes(a.id);return(<button key={a.id} onClick={()=>toggleAllergen(a.id)} style={{display:'inline-flex',alignItems:'center',gap:4,padding:'3px 8px',borderRadius:20,fontSize:11,fontWeight:600,cursor:'pointer',fontFamily:'inherit',border:`1px solid ${on?'var(--red-b)':'var(--bdr)'}`,background:on?'var(--red-d)':'transparent',color:on?'var(--red)':'var(--t3)'}}><span style={{width:13,height:13,borderRadius:3,background:on?'var(--red)':'var(--bg3)',display:'flex',alignItems:'center',justifyContent:'center',fontSize:8,fontWeight:700,color:on?'#fff':'var(--t3)',flexShrink:0}}>{a.icon}</span>{a.label}</button>);})}
                </div>
              </div>
            )}
            <div style={{flex:1,overflowY:'auto',padding:'10px 12px'}}>
              {!search&&cat==='quick'&&(
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:12,paddingBottom:10,borderBottom:'1px solid var(--bdr)'}}>
                  <div>
                    <div style={{fontSize:14,fontWeight:700,color:'var(--t1)'}}>Quick picks</div>
                    {/* v5.5.962: label keys on what the resolver ACTUALLY returned
                        (source), not the configured mode — auto mode falling back to
                        pins (no sales for this daypart, demo, everything 86'd) must
                        never claim "Best sellers". */}
                    <div style={{fontSize:11,color:'var(--t3)',marginTop:1}}>
                      {quickResolved.source==='ranked' ? 'Best sellers' : quickResolved.source==='mixed' ? 'Pins + best sellers' : 'Set in Back Office'} · {daypart}
                    </div>
                  </div>
                  <span style={{fontSize:11,fontWeight:700,padding:'3px 10px',borderRadius:20,background:'var(--acc-d)',border:'1px solid var(--acc-b)',color:'var(--acc)',display:'inline-flex',alignItems:'center',gap:4}}><Icon name="bolt" size={11}/>
                    {quickResolved.source==='pins' ? `${quickItems.length} pinned`
                     : quickResolved.source==='ranked' ? `${quickItems.length} ranked`
                     : `${quickResolved.pinnedCount} pinned + ${quickResolved.rankedCount} ranked`}
                  </span>
                </div>
              )}
              {search&&displayItems.length>0&&(
                <div style={{display:'flex',justifyContent:'space-between',alignItems:'center',marginBottom:10,paddingBottom:8,borderBottom:'1px solid var(--bdr)'}}>
                  <div style={{fontSize:12,color:'var(--t3)'}}>
                    <span style={{fontWeight:700,color:'var(--t1)'}}>{displayItems.length}</span> result{displayItems.length!==1?'s':''} for <span style={{color:'var(--acc)',fontWeight:600}}>"{search}"</span>
                  </div>
                  <button onClick={()=>setSearch('')} style={{fontSize:11,color:'var(--t4)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit',fontWeight:600,padding:0}}>✕ Clear</button>
                </div>
              )}
            {/* Subcategory pills */}
            {!search && cat !== 'quick' && subCategories.length > 0 && (
              <div style={{ display:'flex', gap:4, padding:'6px 0 10px', flexWrap:'wrap' }}>
                <button onClick={() => { setSubCat(null); setRightTab('menu'); setModalItem(null); setEditLine(null); setComboItem(null); setEditPick(null); }} style={{ padding:'4px 12px', borderRadius:20, cursor:'pointer', fontFamily:'inherit', fontSize:11, fontWeight:!subCat?800:500, border:'none', background:!subCat?'var(--acc)':'var(--bg3)', color:!subCat?'#0b0c10':'var(--t3)' }}>All</button>
                {subCategories.map(sc => {
                  const a = subCat === sc.id, cl = sc.color||'var(--acc)';
                  return (<button key={sc.id} onClick={() => { setSubCat(sc.id); setRightTab('menu'); setModalItem(null); setEditLine(null); setComboItem(null); setEditPick(null); }} style={{ padding:'4px 12px', borderRadius:20, cursor:'pointer', fontFamily:'inherit', fontSize:11, fontWeight:a?800:500, border:`1.5px solid ${a?cl:'var(--bdr)'}`, background:a?`${cl}20`:'var(--bg3)', color:a?cl:'var(--t3)', display:'inline-flex', alignItems:'center', gap:5 }}>{sc.icon && <EmojiIcon value={sc.icon} size={13}/>}{sc.label}</button>);
                })}
              </div>
            )}
            {/* v5.7.38: columns live in .prod-grid (globals.css) — 6 normally, 5 at ≤1260px so 11" iPads stop clipping tiles */}
            <div className="prod-grid" style={{gridAutoRows:`minmax(${compact?80:110}px,auto)`,gap:compact?4:8}}>
                {displayItems.map(item=>{
                  // Spacer — empty transparent cell, invisible to customers
                  if (item._spacer) return <div key={item.id} style={{ borderRadius:14, background:'transparent', pointerEvents:'none' }}/>;

                  // Resolve category colour/icon from store (Menu Manager categories)
                  // v5.5.890: Map lookups (memoized above) — was a full scan per tile per render.
                  const storeCat = catById.get(item.cat);
                  const legacyMeta = CAT_META[item.cat] || CAT_META.quick;
                  const catColor = storeCat?.color || legacyMeta.color || 'var(--acc)';
                  const catIcon  = storeCat?.icon  || legacyMeta.icon  || 'utensils';
                  const flagged=allergens.some(a=>item.allergens?.includes(a));
                  const is86=eightySixIds.includes(item.id);
                  const rank=cat==='quick'?QUICK_IDS.indexOf(item.id):-1;
                  const isHot=rank>=0&&rank<3;
                  const variantKids=childrenByParent.get(item.id)||[];
                  const isVariantParent=variantKids.length>0||item.type==='variants';
                  // The tile shows what the cart charges. MENU_ITEMS.price is
                  // already resolved for the live order type and device menu
                  // (tier, channel, base), and a size child is priced by
                  // running that same resolver on the CHILD row, so "from" is
                  // the cheapest size at the price it will actually be charged.
                  // Both used to read pricing.base, so under the Bar tier the
                  // tile said "from £2.85" while the cart line was £1.23.
                  const fromPrice=isVariantParent&&variantKids.length>0
                    ? (variantFromPrice(item, variantKids, orderType, deviceMenuId)??0)
                    : (item.price??item.pricing?.base??0);
                  const hasOptions=(item.assignedModifierGroups?.length>0)||(item.assignedInstructionGroups?.length>0)||(item.modifierGroups?.length>0);
                  const accentColor = is86?'var(--t4)':flagged?'var(--red)':catColor;
                  const count = dailyCounts[item.id];
                  const isLow = count && count.remaining <= 3 && count.remaining > 0;
                  const displayName = item.menuName || item.name || 'Item';

                  // Long-press handlers — 600ms hold opens item info sheet
                  const handlePressStart = (e) => {
                    e.preventDefault();
                    longPressTimer.current = setTimeout(() => {
                      setInfoItem(item);
                    }, 600);
                  };
                  const handlePressEnd = () => {
                    clearTimeout(longPressTimer.current);
                  };

                  const tileImage = productImage(item, defaultProductImage);
                  const hasImg = showItemImages && tileImage && !is86;
                  // 5.12.115 (lib/soldAs.js): not sold on this order's order type: greyed, and it says so.
                  const notForType = !is86 && !isSoldAs(item, orderType, rawItems);

                  return(
                    <button key={item.id}
                      onClick={()=>handleItemTap(item)}
                      onMouseDown={handlePressStart}
                      onMouseUp={handlePressEnd}
                      onMouseLeave={handlePressEnd}
                      onTouchStart={handlePressStart}
                      onTouchEnd={handlePressEnd}
                      className={`prod-card${is86?' prod-card--disabled':''}${lastAddedUid===item.id?' add-pulse':''}`}
                      data-not-sold-as={notForType ? soldAsKey(orderType) : undefined}
                      aria-disabled={notForType || undefined}
                      style={{
                        minHeight:108,
                        ...(notForType ? { opacity:.42, filter:'grayscale(.85)' } : {}),
                        ...(hasImg ? {
                          backgroundImage: `url(${tileImage})`,
                          backgroundSize: 'cover',
                          backgroundPosition: 'center',
                        } : (is86 ? {} : {
                          // v5.5.353 ServOS: category-colour tinted tile (left stripe already uses catColor)
                          backgroundImage: `linear-gradient(160deg, ${catColor}1c, ${catColor}06)`,
                          borderColor: `${catColor}33`,
                        })),
                      }}>
                      {/* Full overlay when image is showing — dark at bottom for text, subtle at top */}
                      {hasImg && (
                        <div style={{
                          position:'absolute', inset:0, borderRadius:'inherit',
                          background:'linear-gradient(to top, rgba(0,0,0,.88) 0%, rgba(0,0,0,.55) 45%, rgba(0,0,0,.25) 75%, rgba(0,0,0,.1) 100%)',
                          zIndex:0,
                        }}/>
                      )}
                      {/* Left colour bar — hidden when image is showing */}
                      {!hasImg && <div style={{
                        position:'absolute',left:0,top:0,bottom:0,width:4,
                        background:is86?'var(--bg5)':flagged?'var(--red)':isHot?catColor:`${catColor}60`,
                        borderRadius:'14px 0 0 14px',
                      }}/>}
                      <div style={{padding:compact?'6px 6px 5px 8px':'12px 12px 11px 16px',flex:1,display:'flex',flexDirection:'column',position:'relative',zIndex:1}}>
                        {/* Top row: emoji/icon + badges — hide emoji when image fills the space */}
                        <div style={{display:'flex',alignItems:'flex-start',justifyContent:'space-between',marginBottom:8}}>
                          {!hasImg && (
                      is86 ? <Icon name="ban" size={23} style={{color:'var(--red)'}} />
                      : flagged ? <Icon name="warn" size={23} style={{color:'var(--red)'}} />
                      : <EmojiIcon value={catIcon} fallback="utensils" size={23} stroke={1.8} style={{color:catColor}} />
                    )}
                          {hasImg && <span/>}
                          <div style={{display:'flex',gap:3,flexDirection:'column',alignItems:'flex-end'}}>
                            {notForType&&(
                              <span data-testid="pos-not-sold-as" style={{fontSize:9,fontWeight:800,padding:'2px 6px',borderRadius:4,background:hasImg?'rgba(0,0,0,.6)':'var(--bg4)',color:hasImg?'#fff':'var(--t2)',border:'none',textAlign:'right'}}>
                                Not for {notForWord}
                              </span>
                            )}
                            {count&&!is86&&(
                              <span style={{fontSize:9,fontWeight:800,padding:'2px 6px',borderRadius:4,
                                background:hasImg?(isLow?'rgba(232,160,32,.85)':'rgba(34,197,94,.85)'):(isLow?'rgba(232,160,32,.2)':'rgba(34,197,94,.15)'),
                                color:hasImg?'#fff':(isLow?'var(--acc)':'var(--grn)'),
                                border:'none',
                              }}>
                                {count.remaining} left
                              </span>
                            )}
                            {isHot&&!is86&&!flagged&&!count&&(
                              <span style={{fontSize:9,fontWeight:800,padding:'2px 5px',borderRadius:4,
                                background:hasImg?'rgba(0,0,0,.5)':`${catColor}25`,
                                color:hasImg?'#fff':catColor,letterSpacing:.02,
                              }}>#{rank+1}</span>
                            )}
                            {flagged&&<span style={{fontSize:9,fontWeight:800,padding:'2px 5px',borderRadius:4,background:'var(--red)',color:'#fff',display:'inline-flex',alignItems:'center',gap:3}}><Icon name="warn" size={10} />allergen</span>}
                            {is86&&<span style={{fontSize:9,fontWeight:800,padding:'2px 5px',borderRadius:4,background:'var(--red-d)',color:'var(--red)',border:'1px solid var(--red-b)'}}>86'd</span>}
                          </div>
                        </div>
                        {/* Name — v5.7.38: .prod-card-name = two-line clamp + ellipsis (was a hard clip at narrow widths) */}
                        <div className="prod-card-name" style={{
                          fontSize:13,fontWeight:700,lineHeight:1.3,flex:1,marginBottom:8,
                          color:is86?'var(--t4)':flagged?'var(--red)':hasImg?'#fff':'var(--t1)',
                          textShadow:hasImg?'0 1px 4px rgba(0,0,0,1), 0 2px 8px rgba(0,0,0,.8)':'none',
                        }}>{item.name}</div>
                        {/* Bottom: price + type badge + 86 button */}
                        <div style={{display:'flex',alignItems:'baseline',justifyContent:'space-between',gap:4}}>
                          <div style={{
                            fontSize:compact?13:18,fontWeight:800,
                            color:hasImg?'#fff':accentColor,
                            fontFamily:'var(--font-mono)',letterSpacing:'-.01em',
                            textShadow:hasImg?'0 1px 6px rgba(0,0,0,1)':'none',
                          }}>
                            {item.type==='variants'?`from ${money(fromPrice)}`:`${money(fromPrice)}`}
                          </div>
                          <div style={{display:'flex',gap:3,alignItems:'center',flexShrink:0}}>
                            {item.type!=='simple'&&<span style={{fontSize:9,fontWeight:700,padding:'2px 5px',borderRadius:5,
                              background:hasImg?'rgba(255,255,255,.2)':'var(--bg4)',
                              color:hasImg?'#fff':'var(--t3)',
                              letterSpacing:.02,
                              border:hasImg?'1px solid rgba(255,255,255,.3)':'none',
                            }}>
                              {comboHasSteps(item)?'Combo':item.type==='variants'?'▾ sizes':'⊕ opts'}
                            </span>}

                          </div>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
              {displayItems.length===0&&(
                <div style={{textAlign:'center',padding:'80px 0',color:'var(--t3)'}}>
                  {cat === 'quick' && quickItems.length === 0 ? (
                    <>
                      <div style={{marginBottom:12,opacity:.4,display:'flex',justifyContent:'center',color:'var(--t3)'}}><Icon name="bolt" size={40}/></div>
                      <div style={{fontSize:15,fontWeight:700,color:'var(--t2)',marginBottom:6}}>
                        {quickScreenMode==='manual' ? 'Quick screen not configured' : 'No sales history yet'}
                      </div>
                      <div style={{fontSize:12,color:'var(--t4)',marginBottom:4}}>
                        {quickScreenMode==='manual'
                          ? 'Go to Back Office → Menu Manager → Quick Screen to add items'
                          : 'Best sellers appear as checks close — or pin items in Back Office → Quick Screen'}
                      </div>
                    </>
                  ) : (
                    <>
                      <div style={{marginBottom:12,opacity:.4,display:'flex',justifyContent:'center',color:'var(--t3)'}}><Icon name="search" size={40}/></div>
                      <div style={{fontSize:15,fontWeight:700,color:'var(--t2)',marginBottom:6}}>No items found</div>
                      <button onClick={()=>setSearch('')} style={{fontSize:13,color:'var(--acc)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit',fontWeight:600}}>Clear search →</button>
                    </>
                  )}
                </div>
              )}
            </div>
          </>
        )}

        {/* ── Orders hub tab ── */}

        {/* ── History tab ── */}
        {rightTab==='history'&&<CheckHistory/>}

        {/* ── Deliveries (live courier board) tab ── */}
        {rightTab==='deliveries'&&<DeliveriesPanel/>}
      </div>

      {/* Modals */}
      {idGate && (
        <AgeIdScanModal open itemName={idGate.item?.menuName || idGate.item?.name}
          opsLocationId={useStore.getState().challenge21Config?.opsLocationId || null}
          onPass={() => { const it = idGate.item; idOkFor.current = activeTableId || 'walk-in'; setIdGate(null); handleItemTap(it); }}
          onRefuse={() => { setIdGate(null); showToast('Not added: no valid ID', 'warning'); }} />
      )}
      {pendingItem&&<AllergenModal item={comboHasSteps(pendingItem) ? { ...pendingItem, allergens: allergensOnAdd(pendingItem) } : pendingItem} activeAllergens={allergens} onConfirm={()=>{const i=pendingItem;clearPendingItem();openFlow(i);}} onCancel={clearPendingItem}/>}
      {modalItem&&modalItem.type==='pizza'&&<ProductModal key={modalItem.id} item={modalItem} activeAllergens={allergens} onConfirm={(item,mods,cfg,opts)=>{const line=addItem(item,mods,cfg,opts);setModalItem(null);if(line)showToast(`${opts.displayName||item.name} added`,'success');}} onCancel={()=>setModalItem(null)}/>}
      {showCheckout&&<CheckoutModal items={items} subtotal={subtotal} tipBasis={discountedSub} service={service} deliveryFee={deliveryFee} total={total} taxFor={(credits) => getPOSTotals({ creditDiscounts: credits })} orderType={orderType} covers={covers} tableId={activeTableId} seatList={seatList} customer={customer} autoPromo={segPromo?.fresh ? segPromo : null} onClose={()=>setShowCheckout(false)} onComplete={handlePayComplete}/>}
      {linkMemberFor&&<LinkMemberModal customer={linkMemberFor} onLinked={applyMemberLink} onClose={()=>setLinkMemberFor(null)}/>}
      {/* 30 Sep 2026: Cancel leaves the order exactly as it was. It used to put the order back on dine in,
          which flipped a takeaway to dine in when staff opened Add customer and changed their mind. The
          type only changes on confirm, so there is nothing to undo. forTable picks the dine in copy. */}
      {showCustomerModal&&<CustomerModal orderType={pendingOrderType||orderType} forTable={!!activeTableId} existing={customer} onConfirm={c=>{setShowCustomerModal(false);setCustomer(c);if(pendingOrderType&&pendingOrderType!=='dine-in'){setOrderType(pendingOrderType);}setPendingOrderType(null);if(activeTableId){const t=tables.find(x=>x.id===activeTableId);if(t)saveTableSession(activeTableId,{...t.session,customer:c});}showToast(`${c.name} attached to order`,'success');announceFormCustomer(c);}} onCancel={()=>{setShowCustomerModal(false);setPendingOrderType(null);}}/>}

      {/* Void modal */}
      {voidTarget&&(
        <VoidModal
          type={voidTarget.type}
          title={voidTarget.type==='item'&&isComboLine(voidTarget.item)?'Void Combo':null}
          items={voidTarget.type==='item'?comboLinesOf(items, voidTarget.item).filter(i=>!i.voided):items.filter(i=>!i.voided)}
          totalValue={voidTarget.type==='item'?(isComboLine(voidTarget.item)?comboLinesTotal(comboLinesOf(items, voidTarget.item)):voidTarget.item.price*voidTarget.item.qty):subtotal}
          onConfirm={(opts)=>{
            // activeTableId null = the walk in order (store voidItem / voidCheck take both).
            if (voidTarget.type==='item') voidItem(activeTableId||null, voidTarget.item.uid, opts);
            else voidCheck(activeTableId||null, opts);
            setVoidTarget(null);
          }}
          onCancel={()=>setVoidTarget(null)}
        />
      )}

      {/* Discount modal */}
      {showDiscount&&(
        <DiscountModal
          items={items.filter(i=>!isNoDiscountLine(i)) /* v5.11.118: a gift card is never discounted */
            /* 5.12.123: a Combo is ONE row, at what the whole Combo comes to: its picks are not offered on their own (a discount on it covers all of it) */
            .filter(i=>!isComboPick(i)).map(i => isComboLine(i) ? { ...i, price: comboLinesTotal(comboLinesOf(items, i)), qty: 1 } : i)}
          subtotal={linesAfterItemDiscounts(items)}
          onConfirm={(disc)=>{
            if (disc.scope==='check') {
              if (activeTableId) addCheckDiscount(activeTableId, disc);
              else addWalkInDiscount(disc);
            } else {
              // Item-level: apply to each selected item
              disc.itemUids?.forEach(uid => {
                const item = items.find(i=>i.uid===uid);
                if (item) addItemDiscount(activeTableId, uid, { id:`disc-${uid}`, label:disc.label, type:disc.type, value:disc.value, presetId:disc.presetId ?? null, kind:disc.kind ?? null, manager:disc.manager ?? null });
              });
            }
            showToast(`${disc.label} applied`, 'success');
            setShowDiscount(false);
          }}
          onCancel={()=>setShowDiscount(false)}
        />
      )}

      {/* Receipt modal */}
      {showReceipt&&(
        <ReceiptModal
          items={items} subtotal={subtotal} service={service} total={total} taxBreakdown={billTax}
          checkDiscount={checkDiscount}
          discounts={receiptDiscountLines(items, activeTableId ? (tables.find(t => t.id === activeTableId)?.session?.discounts || []) : (useStore.getState().walkInOrder?.discounts || []), autoDiscounts)}
          orderType={orderType}
          tableLabel={activeTable?.label}
          server={session?.server || staff?.name}
          covers={covers}
          customer={customer}
          onClose={()=>setShowReceipt(false)}
        />
      )}

      {/* Reprint modal */}
      {showReprint&&(
        <ReprintModal
          items={items.filter(i=>i.status==='sent' && !i.noKitchen) /* 5.12.123: a Combo's own line never went to the kitchen */}
          tableLabel={activeTable?.label || orderTypeLabel}
          onClose={()=>setShowReprint(false)}
          onReprint={(uids)=>{
            // v5.7.72: this handler was toast-only since the modal shipped — nothing
            // ever reached a printer. The store action routes real per-centre jobs.
            const stations = reprintKitchenTickets(uids);
            if (stations > 0) showToast(`Reprinted ${uids.length} item${uids.length!==1?'s':''} to ${stations} station${stations!==1?'s':''}`, 'success');
          }}
        />
      )}
      {showGift&&(()=>{
        const minor = cleanGiftAmountMinor(giftAmount);
        const fmt = (m) => moneyMinor(m, location?.currency);
        const add = (m) => {
          const line = addGiftCardLine(m);
          if (!line) { showToast(`Gift card amount: ${giftAmountRuleWords(fmt)}`, 'error'); return; }
          showToast(`Gift card ${fmt(m)} added`, 'success');
          setShowGift(false); setGiftAmount('');
        };
        return (
        <div className="modal-back"><div className="modal-box" style={{maxWidth:360}} data-testid="gift-amount-modal">
          <div style={{fontSize:16,fontWeight:600,marginBottom:6,color:'var(--t1)'}}>Gift card</div>
          <div style={{fontSize:12,color:'var(--t3)',marginBottom:14}}>{activeTaxText('No VAT at the sale. The card is loaded or printed after payment.')}</div>
          {/* 5.12.321 (Peter, 18 Dec 2026): check what is left on a card, without selling one. */}
          <button className="btn btn-ghost" data-testid="gift-check-balance" style={{width:'100%',marginBottom:14}} onClick={()=>{setShowGift(false);setGiftAmount('');useStore.getState().openGiftBalance('');}}>Check a card's balance</button>
          <div style={{display:'grid',gridTemplateColumns:'repeat(4,1fr)',gap:8,marginBottom:12}}>
            {GIFT_CARD_PRESETS_MINOR.map(m=>(
              <button key={m} className="btn btn-ghost" style={{padding:'12px 0',fontSize:15,fontWeight:800,fontFamily:'var(--font-mono)'}} onClick={()=>add(m)}>{fmt(m)}</button>
            ))}
          </div>
          <div style={{marginBottom:16}}>
            <label style={{display:'block',fontSize:11,color:'var(--t2)',fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',marginBottom:6}}>Other amount</label>
            <input className="input" type="number" inputMode="decimal" min="5" max="500" step="0.01" placeholder="0.00" value={giftAmount} autoFocus
              onChange={e=>setGiftAmount(e.target.value)}
              onKeyDown={e=>{if(e.key==='Enter'&&minor!=null){e.preventDefault();add(minor);}}}/>
            <div style={{fontSize:11,color:giftAmount&&minor==null?'var(--red)':'var(--t3)',marginTop:6}}>{giftAmountRuleWords(fmt)}</div>
          </div>
          <div style={{display:'flex',gap:8}}>
            <button className="btn btn-ghost" style={{flex:1}} onClick={()=>{setShowGift(false);setGiftAmount('');}}>Cancel</button>
            <button className="btn btn-acc" style={{flex:1}} disabled={minor==null} onClick={()=>add(minor)}>Add</button>
          </div>
        </div></div>
        );
      })()}
      {giftActivate&&(
        <GiftActivateModal
          closedCheckId={giftActivate.closedCheckId}
          checkRef={giftActivate.checkRef}
          items={giftActivate.items}
          server={giftActivate.server}
          location={location}
          onClose={()=>{const then=giftActivate.then;setGiftActivate(null);if(then)setSurface(then);}}
        />
      )}
      {showCustom&&(
        <div className="modal-back"><div className="modal-box" style={{maxWidth:360}}>
          <div style={{fontSize:16,fontWeight:600,marginBottom:16,color:'var(--t1)'}}>Custom item</div>
          <div style={{marginBottom:12}}><label style={{display:'block',fontSize:11,color:'var(--t2)',fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',marginBottom:6}}>Item name</label><input className="input" placeholder="Today's special, Staff meal…" value={customName} onChange={e=>setCustomName(e.target.value)} autoFocus/></div>
          <div style={{marginBottom:12}}><label style={{display:'block',fontSize:11,color:'var(--t2)',fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',marginBottom:6}}>Price ({currencySymbol()})</label><input className="input" type="number" placeholder="0.00" value={customPrice} onChange={e=>setCustomPrice(e.target.value)}/></div>
          <div style={{marginBottom:20}}><label style={{display:'block',fontSize:11,color:'var(--t2)',fontWeight:700,textTransform:'uppercase',letterSpacing:'.06em',marginBottom:6}}>Kitchen note</label><input className="input" placeholder="Allergy note, special request…" value={customNote} onChange={e=>setCustomNote(e.target.value)}/></div>
          <div style={{display:'flex',gap:8}}>
            <button className="btn btn-ghost" style={{flex:1}} onClick={()=>{setShowCustom(false);setCustomName('');setCustomPrice('');setCustomNote('');}}>Cancel</button>
            <button className="btn btn-acc" style={{flex:1}} disabled={!customName.trim()||!customPrice} onClick={()=>{addCustomItem(customName.trim(),customPrice,customNote);showToast(`${customName} added`,'success');setShowCustom(false);setCustomName('');setCustomPrice('');setCustomNote('');}}>Add to order</button>
          </div>
        </div></div>
      )}

      {/* 30 Sep 2026 / 5 Nov 2026: the Order details pop up before Send or Pay on a walk in order (profile switches, no skip) */}
      {detailsFor && <OrderDetailsModal action={detailsFor} deviceConfig={deviceConfig} ask={detailsNeeded} orderType={orderType} enabledOrderTypes={allowedOrderTypes} walkInOrder={walkInOrder} onConfirm={onDetailsEntered} onClose={()=>setDetailsFor(null)}/>}

      {/* Allergen confirmation gate before checkout */}
      {showAllergenGate && (
        <AllergenCheckoutModal
          items={items}
          onConfirm={()=>{ setShowAllergenGate(false); setShowCheckout(true); }}
          onCancel={()=>setShowAllergenGate(false)}
        />
      )}

      {/* Table actions — covers edit + transfer */}
      {showTableActions && activeTable && (
        <TableActionsModal
          table={activeTable}
          onClose={()=>setShowTableActions(false)}
        />
      )}

      {/* Order type / send modal */}
      {showSendModal && (
        <OrderTypeModal
          items={items}
          onClose={() => setShowSendModal(false)}
          onComplete={(result) => {
            // Always close modals first
            setShowSendModal(false);
            setShowCheckout(false);

            // Use store directly for all actions to avoid async state timing issues
            const store = useStore.getState();

            if (result.type === 'counter') {
              store.setCustomer({ name: result.name, isASAP: true, isNamedDineIn: true, channel: 'counter' });
              store.setOrderType('dine-in');
              // 30 Sep 2026 / 5 Nov 2026: with the pop up on, a counter order answers it first.
              if (needsOrderDetails({ deviceConfig, orderType: 'dine-in', activeTableId: null, walkInOrder: store.walkInOrder })) { setDetailsFor('send'); return; }
              store.sendToKitchen();
              store.clearWalkIn();
              showToast(result.name ? `${result.name} — sent to kitchen` : 'Sent to kitchen', 'success');

            } else if (result.type === 'takeaway' || result.type === 'collection' || result.type === 'drive-thru') {
              store.setCustomer({ name: result.name, phone: result.phone, collectionTime: result.time, isASAP: result.isASAP });
              store.setOrderType(result.type);
              store.sendToKitchen();
              store.clearWalkIn();
              // v5.5.799: 'Not needed' mode sends with no name — the order shows its short ref.
              showToast(result.name ? `${result.name} — ${activeOrderType(result.type)} sent` : `${activeOrderType(result.type)} sent`, 'success');

            } else if (result.type === 'delivery') {
              store.setCustomer({ name: result.name, phone: result.phone, address: result.address, isASAP: false });
              store.setOrderType('delivery');
              store.sendToKitchen();
              store.clearWalkIn();
              showToast(`Delivery for ${result.name} sent`, 'success');

            } else if (result.type === 'dine-in' && result.action === 'new') {
              // Seat items at a free table, then immediately send to kitchen
              store.seatTableWithItems(result.tableId, items, { server: store.staff?.name, covers: 1 });
              // seatTableWithItems sets the active table — send to kitchen right away
              store.sendToKitchen();
              store.clearWalkIn();
              store.setActiveTableId(null);
              setSurface('tables');
              showToast(`${result.tableLabel} — seated & sent to kitchen`, 'success');

            } else if (result.type === 'dine-in' && result.action === 'merge') {
              // Add items to an occupied table's existing check, then send to kitchen
              store.mergeItemsToTable(result.tableId, items);
              // mergeItemsToTable sets activeTableId to the target table
              store.sendToKitchen();
              store.clearWalkIn();
              store.setActiveTableId(null);
              setSurface('tables');
              showToast(`Added to ${result.tableLabel} — sent to kitchen`, 'success');

            } else if (result.type === 'dine-in' && result.action === 'split') {
              // Create a new separate check on the same table (T1.2)
              store.splitTableCheck(result.tableId, items, store.staff?.name);
              // splitTableCheck sets activeTableId to the new child — send to kitchen now
              store.sendToKitchen();
              store.clearWalkIn();
              setActiveTableId(null);
              setSurface('tables');
              showToast(`New check at ${result.tableLabel} — sent to kitchen`, 'success');

            } else if (result.type === 'bar' && result.action === 'new') {
              const tab = store.openTab({ name: result.tabName });
              store.addRoundToTab(tab.id, items);
              store.setCustomer({ name: result.tabName });
              store.setOrderType('dine-in');
              store.sendToKitchen();
              store.clearWalkIn();
              setSurface('bar');
              showToast(`Bar tab "${result.tabName}" opened`, 'success');

            } else if (result.type === 'bar' && result.action === 'add') {
              const addRes = store.addRoundToTab(result.tabId, items);
              if (addRes && addRes.ok === false) {
                // Over the tab's card hold — keep the order on the POS so staff can cash off or trim it.
                // addRoundToTab already showed the explanatory toast.
              } else {
                store.setCustomer({ name: result.tabName });
                store.setOrderType('dine-in');
                store.sendToKitchen();
                store.clearWalkIn();
                setSurface('bar');
                showToast(`Added to "${result.tabName}"`, 'success');
              }
            }
          }}
        />
      )}

      {/* Item info modal — long press */}
      {infoItem&&(
        <ItemInfoModal
          item={infoItem}
          is86={eightySixIds.includes(infoItem.id)}
          onToggle86={()=>{
            // v5.5.825: say so when the un-86 also cleared an exhausted count, so
            // staff know the item is now untracked and a new count is needed.
            const _was86 = eightySixIds.includes(infoItem.id);
            const _dc = dailyCounts?.[infoItem.id];
            const _clearedCount = _was86 && _dc && typeof _dc.remaining === 'number' && _dc.remaining <= 0;
            toggle86(infoItem.id);
            showToast(
              _was86
                ? `${infoItem.name} un-86'd${_clearedCount ? ' — count cleared, set a new count to track it again' : ''}`
                : `${infoItem.name} 86'd`,
              'warning');
          }}
          onClose={()=>setInfoItem(null)}
          onAddToOrder={()=>{ setInfoItem(null); handleItemTap(infoItem); }}
        />
      )}

      {/* Order review modal */}
      {showReview&&(
        <OrderReviewModal
          items={items}
          subtotal={subtotal}
          service={service}
          total={total}
          checkDiscount={checkDiscount}
          orderType={orderType}
          tableLabel={activeTable?.label}
          server={session?.server||staff?.name}
          covers={covers}
          customer={customer}
          onClose={()=>setShowReview(false)}
          onCheckout={()=>{ setShowReview(false); if(items.length>0) { if (forNewCheck) { if (placeNewCheck()) setShowCheckout(true); } else if (detailsNeeded) setDetailsFor('pay'); else setShowCheckout(true); } }}
          onPrint={()=>{ setShowReview(false); setShowReceipt(true); }}
        />
      )}
    </div>
  );
}

function OrderItem({
  item, covers, orderType, seatList, onQty, onRemove, onNote, onSeat, onCourse, onVoid, onRemoveDiscount, onConfigure=null, namesOnly=false, flash=false, hideCourses=false }) {
  const compact = useCompact();
  const [showMenu, setShowMenu] = useState(false);
  const [editNote, setEditNote] = useState(false);
  const [noteVal, setNoteVal]   = useState(item.notes||'');

  const isCommitted = item.status === 'sent';
  const isVoided    = item.voided || item.status === 'voided';

  const discountedPrice = item.discount
    ? (item.discount.type==='percent'
        ? item.price * (1 - item.discount.value/100)
        : Math.max(0, item.price - item.discount.value/item.qty))
    : item.price;
  const lineTotal = discountedPrice * item.qty;

  if (namesOnly) {
    const price = item.price * item.qty;
    return (
      <div data-line-uid={item.uid} className={flash?'line-flash':undefined} style={{display:'flex',justifyContent:'space-between',alignItems:'center',
        padding:'4px 10px',borderBottom:'1px solid var(--bdr)',gap:8,
        opacity:isVoided?0.4:1}}>
        <span style={{fontSize:11,color:'var(--t1)',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',flex:1}}>
          {item.qty>1&&<span style={{fontWeight:800,color:'var(--acc)',marginRight:4}}>{item.qty}×</span>}
          {item.menuName||item.name}
          {/* A seated guest pick is named "Dish · Size" already: no second size. */}
          {item.variantName&&!String(item.menuName||item.name||'').endsWith(item.variantName)&&<span style={{color:'var(--t4)'}}> · {item.variantName}</span>}
          {isVoided&&<span style={{color:'var(--red)',marginLeft:4,fontSize:9}}>VOID</span>}
        </span>
        <span style={{fontSize:11,fontWeight:700,color:'var(--t2)',fontFamily:'var(--font-mono)',flexShrink:0}}>
          {money(price)}
        </span>
      </div>
    );
  }

  return (
    <div data-line-uid={item.uid} className={flash?'line-flash':undefined} style={{
      background: isVoided ? 'rgba(239,68,68,.04)' : isCommitted ? 'var(--bg2)' : 'var(--bg2)',
      border:`1.5px solid ${isVoided?'var(--red-b)':isCommitted?'rgba(34,197,94,.2)':'var(--bdr)'}`,
      borderRadius:12,
      marginBottom:5,
      opacity: isVoided ? .55 : 1,
      overflow:'hidden',
      position:'relative',
    }}>
      {/* Left status bar */}
      <div style={{
        position:'absolute',left:0,top:0,bottom:0,width:3,
        background:isVoided?'var(--red)':isCommitted?'var(--grn)':'var(--bg5)',
        borderRadius:'12px 0 0 12px',
      }}/>

      <div style={{padding:compact?'6px 8px 6px 10px':'9px 10px 9px 14px'}}>
        <div style={{display:'flex',justifyContent:'space-between',gap:8,alignItems:'flex-start'}}>
          <div style={{flex:1}}>
            <div style={{
              fontSize:13, fontWeight:700, lineHeight:1.3,
              color: isVoided ? 'var(--red)' : 'var(--t1)',
              textDecoration: isVoided ? 'line-through' : 'none',
              display:'flex',alignItems:'center',gap:6,
            }}>
              {item.name}
              {/* v5.11.118: a gift card sold at the till is outside VAT and never discounted */}
              {isGiftCardSaleLine(item) && <span data-testid="gift-line-no-vat" style={{fontSize:9,fontWeight:700,padding:'1px 5px',borderRadius:4,background:'var(--bg4)',color:'var(--t3)',letterSpacing:.04}}>{activeTaxText('no VAT')}</span>}
              {isVoided && <span style={{fontSize:9,fontWeight:800,padding:'1px 5px',borderRadius:4,background:'var(--red-d)',color:'var(--red)',letterSpacing:.04}}>VOIDED</span>}
              {/* v5.7.27: pre-order line seated without its options chosen (how
                  is the steak cooked?) — amber badge opens the same options
                  flow the add path uses. Gone once options are set. */}
              {onConfigure && !isVoided && (
                <button onClick={onConfigure} style={{fontSize:10,fontWeight:800,padding:'2px 8px',borderRadius:5,background:'rgba(245,166,35,.14)',border:'1px solid rgba(245,166,35,.45)',color:'var(--amber, #F5A623)',cursor:'pointer',fontFamily:'inherit',letterSpacing:.02,flexShrink:0}}>Options</button>
              )}
            </div>
            {/* v5.5.965: ONE pass in line order — the old split (mods first, then all
                instructions) forced cooking preferences to the bottom of every line,
                overriding the BO flow order the line was committed with. Instructions
                keep their italic style, just in place. */}
            {item.mods?.map((m,i)=> m._instruction ? (
              <div key={i} style={{fontSize:11,color:'var(--t3)',marginTop:1,fontStyle:'italic'}}>
                {m.label}
              </div>
            ) : (
              <div key={i} style={{fontSize:11,color:'var(--t3)',marginTop:1,display:'flex',justifyContent:'space-between'}}>
                <span>{m.label}</span>
                {m.price>0&&<span style={{color:'var(--acc)',fontFamily:'var(--font-mono)'}}>+{money(m.price)}</span>}
              </div>
            ))}
            {item.notes && (
              <div style={{fontSize:11,color:'var(--t3)',marginTop:1,fontStyle:'italic'}}><Icon name="note" size={11} style={{display:'inline-block',verticalAlign:'-2px',marginRight:4}}/>{item.notes}</div>
            )}

            {/* Item discount */}
            {item.discount && !isVoided && (
              <div style={{display:'flex',alignItems:'center',gap:5,marginTop:3}}>
                <span style={{fontSize:11,color:'var(--grn)',fontWeight:600,display:'inline-flex',alignItems:'center',gap:4}}><Icon name="tag" size={11}/>{item.discount.label}</span>
                <span style={{fontSize:11,color:'var(--grn)',fontFamily:'var(--font-mono)'}}>−{money((item.price*item.qty - lineTotal))}</span>
                <button onClick={onRemoveDiscount} style={{fontSize:11,color:'var(--t4)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit',lineHeight:1}}>✕</button>
              </div>
            )}

            {/* Inline note editor (not on a gift card line: nothing goes to the kitchen) */}
            {!isVoided && !isGiftCardSaleLine(item) && (editNote ? (
              <div style={{marginTop:6}}>
                <input autoFocus value={noteVal} onChange={e=>setNoteVal(e.target.value)}
                  onKeyDown={e=>{if(e.key==='Enter'){onNote(noteVal);setEditNote(false);}if(e.key==='Escape'){setNoteVal(item.notes||'');setEditNote(false);}}}
                  placeholder="No ice, well done, allergy note…"
                  style={{width:'100%',background:'var(--bg4)',border:'1.5px solid var(--acc-b)',borderRadius:7,padding:'5px 9px',color:'var(--t1)',fontSize:12,fontFamily:'inherit',outline:'none'}}/>
                <div style={{display:'flex',gap:5,marginTop:4}}>
                  <button onClick={()=>{onNote(noteVal);setEditNote(false);}} style={{flex:1,height:26,borderRadius:6,cursor:'pointer',fontFamily:'inherit',background:'var(--acc)',border:'none',color:'#0b0c10',fontSize:11,fontWeight:800}}>Save</button>
                  <button onClick={()=>{setNoteVal(item.notes||'');setEditNote(false);}} style={{flex:1,height:26,borderRadius:6,cursor:'pointer',fontFamily:'inherit',background:'var(--bg4)',border:'1px solid var(--bdr)',color:'var(--t3)',fontSize:11}}>Cancel</button>
                </div>
              </div>
            ) : (
              <div onClick={()=>{setNoteVal(item.notes||'');setEditNote(true);}} style={{marginTop:5,padding:'4px 8px',borderRadius:7,cursor:'pointer',border:`1px dashed ${item.notes?'rgba(249,115,22,.4)':'var(--bdr)'}`,fontSize:11,display:'flex',alignItems:'center',gap:5,color:item.notes?'#f97316':'var(--t4)',transition:'all .12s'}}>
                <Icon name="note" size={12} />
                <span style={{fontStyle:item.notes?'italic':'normal'}}>{item.notes||'Add note…'}</span>
              </div>
            ))}

            {item.allergens?.length>0&&!isVoided&&(
              <div style={{fontSize:10,color:'var(--red)',marginTop:3,fontWeight:600,display:'flex',alignItems:'center',gap:4}}><Icon name="warn" size={11}/>{item.allergens.map(a=>ALLERGENS.find(x=>x.id===a)?.label).filter(Boolean).join(' · ')}</div>
            )}

            {/* Tags row */}
            {!isVoided && (
              <div style={{display:'flex',gap:4,marginTop:6,flexWrap:'wrap'}}>
                {orderType==='dine-in'&&covers>1&&(
                  <button onClick={()=>setShowMenu(s=>!s)} style={{fontSize:10,fontWeight:700,padding:'2px 7px',borderRadius:5,background:'var(--acc-d)',border:'1px solid var(--acc-b)',color:'var(--acc)',cursor:'pointer',fontFamily:'inherit'}}>
                    {item.seat==='shared'?'Shared':`Seat ${item.seat}`}
                  </button>
                )}
                {!isCommitted && !hideCourses && (
                  <button onClick={()=>setShowMenu(s=>!s)} style={{fontSize:10,fontWeight:700,padding:'2px 7px',borderRadius:5,background:COURSE_COLORS[item.course]?.bg||'var(--bg3)',border:`1px solid ${(COURSE_COLORS[item.course]?.color||'var(--t3)')+'44'}`,color:COURSE_COLORS[item.course]?.color||'var(--t3)',cursor:'pointer',fontFamily:'inherit'}}>
                    {COURSE_COLORS[item.course]?.label || 'Course 1'}
                  </button>
                )}
                {isCommitted&&<span style={{fontSize:10,fontWeight:700,padding:'2px 7px',borderRadius:5,background:'var(--grn-d)',border:'1px solid var(--grn-b)',color:'var(--grn)'}}>✓ Sent</span>}
              </div>
            )}
          </div>

          {/* Price column */}
          <div style={{textAlign:'right',flexShrink:0}}>
            <div style={{fontSize:15,fontWeight:800,color:isVoided?'var(--red)':item.discount?'var(--grn)':'var(--t1)',fontFamily:'var(--font-mono)',textDecoration:isVoided?'line-through':'none'}}>
              {money(lineTotal)}
            </div>
            {item.discount&&!isVoided&&<div style={{fontSize:10,color:'var(--t4)',textDecoration:'line-through',fontFamily:'var(--font-mono)'}}>{money((item.price*item.qty))}</div>}
            {item.qty>1&&!item.discount&&!isVoided&&<div style={{fontSize:10,color:'var(--t4)',fontFamily:'var(--font-mono)'}}>{money(item.price)} ea</div>}
          </div>
        </div>

        {/* Seat/course drawer */}
        {showMenu&&!isVoided&&(
          <div style={{marginTop:8,padding:'10px',background:'var(--bg3)',borderRadius:10,border:'1px solid var(--bdr)'}}>
            {orderType==='dine-in'&&covers>1&&(
              <div style={{marginBottom:10}}>
                <div style={{fontSize:9,fontWeight:800,color:'var(--t4)',textTransform:'uppercase',letterSpacing:'.08em',marginBottom:6}}>Move to seat</div>
                <div style={{display:'flex',gap:4,flexWrap:'wrap'}}>
                  {seatList.map(s=>(
                    <button key={s} onClick={()=>{onSeat(s);setShowMenu(false);}} style={{padding:'4px 10px',borderRadius:7,cursor:'pointer',fontFamily:'inherit',fontSize:11,fontWeight:700,background:item.seat===s?'var(--acc-d)':'var(--bg4)',border:`1.5px solid ${item.seat===s?'var(--acc)':'var(--bdr)'}`,color:item.seat===s?'var(--acc)':'var(--t3)'}}>
                      {s==='shared'?'Shared':`S${s}`}
                    </button>
                  ))}
                </div>
              </div>
            )}
            {!hideCourses && (
            <div>
              <div style={{fontSize:9,fontWeight:800,color:'var(--t4)',textTransform:'uppercase',letterSpacing:'.08em',marginBottom:6}}>Move to course</div>
              <div style={{display:'flex',gap:4,flexWrap:'wrap'}}>
                {Object.entries(COURSE_COLORS).map(([c,cc])=>(
                  <button key={c} onClick={()=>{onCourse(parseInt(c));setShowMenu(false);}} style={{padding:'4px 10px',borderRadius:7,cursor:'pointer',fontFamily:'inherit',fontSize:11,fontWeight:700,background:item.course===parseInt(c)?cc.bg:'var(--bg4)',border:`1.5px solid ${item.course===parseInt(c)?cc.color:'var(--bdr)'}`,color:item.course===parseInt(c)?cc.color:'var(--t3)'}}>
                    {cc.label}
                  </button>
                ))}
              </div>
            </div>
            )}
            <button onClick={()=>setShowMenu(false)} style={{marginTop:8,fontSize:11,color:'var(--t4)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit',fontWeight:600}}>Done</button>
          </div>
        )}

        {/* Bottom controls */}
        {!isVoided && (
          <div style={{display:'flex',alignItems:'center',gap:8,marginTop:8}}>
            {/* Qty stepper — bigger touch targets */}
            <div style={{display:'flex',alignItems:'center',background:'var(--bg3)',border:'1px solid var(--bdr)',borderRadius:9,overflow:'hidden'}}>
              <button onClick={()=>onQty(-1)} style={{width:30,height:28,background:'transparent',border:'none',color:'var(--t2)',fontSize:16,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center',transition:'background .1s'}}
                onMouseEnter={e=>e.currentTarget.style.background='var(--bg4)'}
                onMouseLeave={e=>e.currentTarget.style.background='transparent'}>−</button>
              <div style={{width:28,height:28,display:'flex',alignItems:'center',justifyContent:'center',fontSize:13,fontWeight:800,color:'var(--t1)',fontFamily:'var(--font-mono)'}}>{item.qty}</div>
              <button onClick={()=>onQty(1)} style={{width:30,height:28,background:'transparent',border:'none',color:'var(--t2)',fontSize:16,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center',transition:'background .1s'}}
                onMouseEnter={e=>e.currentTarget.style.background='var(--bg4)'}
                onMouseLeave={e=>e.currentTarget.style.background='transparent'}>+</button>
            </div>

            <div style={{marginLeft:'auto',display:'flex',gap:6}}>
              {/* Pending: Remove. Committed: Void (requires PIN) */}
              {isCommitted ? (
                <button onClick={onVoid} style={{height:28,padding:'0 10px',borderRadius:7,cursor:'pointer',fontFamily:'inherit',fontSize:11,fontWeight:700,background:'var(--red-d)',border:'1px solid var(--red-b)',color:'var(--red)'}}>Void</button>
              ) : (
                <button onClick={onRemove} style={{height:28,padding:'0 10px',borderRadius:7,cursor:'pointer',fontFamily:'inherit',fontSize:11,fontWeight:700,background:'var(--bg4)',border:'1px solid var(--bdr)',color:'var(--t3)'}}>Remove</button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// v5.5.163 — small host component that subscribes to challenge21Prompt state
// and renders the modal when .open is true. Loads config on mount so the
// trigger has something to compare against when a sale closes.
function Challenge21PromptHost() {
  const prompt = useStore(s => s.challenge21Prompt);
  const dismiss = useStore(s => s.dismissChallenge21Prompt);
  const loadCfg = useStore(s => s.loadChallenge21Config);
  useEffect(() => { loadCfg?.(); /* eslint-disable-next-line */ }, []);
  if (!prompt?.open) return null;
  return (
    <Challenge21Modal
      open={true}
      locationId={prompt.locationId}
      opsLocationId={prompt.opsLocationId}
      triggerCount={prompt.triggerCount}
      onClose={() => dismiss?.(true)}
    />
  );
}
