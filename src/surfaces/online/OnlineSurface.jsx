// v5.5.112 — Phase 3a (UI overhaul): branded online ordering surface.
// Customer-facing menu browse + cart. Visual reference: DoorDash / Uber Eats.
//
// Layout:
//   • Tall hero banner with overlay logo + restaurant name + status pill
//   • Sticky category nav strip below hero
//   • Two-column item cards on desktop (image right, name+desc+price left),
//     single-column on mobile
//   • Floating "View basket" CTA on mobile, sidebar cart on wider screens
//
// Cross-DB: menu loaded from OPS via location.ops_location_id (same pattern
// as KioskApp.useKioskMenu). Branding from location.online_branding (set
// in BO → Online ordering) with fallback to ops receipt_branding.

import { useEffect, useMemo, useRef, useState } from 'react';
import { venueDisplayName } from '../../lib/venueDisplayName';
import { venueServiceRuleCached } from '../../lib/db';   // v5.11.81 round 1: the QR service rule, asked as the menu loads
import { productImage, resolveDefaultProductImage } from '../../lib/productImage';
import { supabase, platformSupabase } from '../../lib/supabase';
import { prepMinutes, prepRuleFromLocation, liveOrderCount } from '../../lib/prepTime';
import { assembleTaxProfiles } from '../../lib/rowMapping';
import { buildLocalTaxCtx, taxCtxHasConfig } from '../../lib/taxCompute';
import { loadCustomerRates, ratesGate, venueExpectsRates } from '../../lib/customerRates';
import { isItemEightySixed } from '../../lib/itemAvailability';
import { resolveItemPrice, repriceCartLines, refusesNoPriceLine } from '../../lib/menuPricing';
// v5.11.81 (channel parity round 2): one rule per channel for the menu shown (lib/channelMenu.js),
// the kiosk's allergen marking (lib/kioskAllergens.js) and the venue's menu translations (lib/menuText.js).
import { channelVisible, storefrontMenuId, categoriesOnMenu, storefrontPriceType } from '../../lib/channelMenu';
import { isSoldAs, notSoldAsWords, optionHiddenOn } from '../../lib/soldAs';
import { itemAllergenIds, unsafeAllergenIds } from '../../lib/kioskAllergens';
// v5.11.108: the one allergen chip row every surface shows (kiosk, online, QR, till).
import AllergenChips, { allergenPaletteFromTheme } from '../../components/AllergenChips.js';
import { useMenuText, itemName as tItemName, itemDescription as tItemDescription, categoryLabel as tCategoryLabel } from '../../lib/menuText';
import { loadMenuTranslationRows, customerMenuLang, applyMenuLang, languageLabel } from '../../lib/menuTextLoad';
import { readAllRows } from '../../lib/venueMenuRead';
// v5.11.93 (multi site stock Drop 2): the stock facts laid over the products; kcal where the venue shows calories.
import { withFacts, showCalories as venueShowsCalories, kcalNote } from '../../lib/menuStockFacts';
import { onlineSectionTrees, itemInSection } from '../../lib/onlineMenuTree';
import { sortCategoriesForMenu, menuById } from '../../lib/menuCategoryOrder';
import { kitchenOverride, receiptOverride } from '../../lib/itemDisplay';
import { lineTaxRefsFor } from '../../lib/taxRefs';
import { lineCategories } from '../../lib/lineCategories';   // round 1 fix: one category rule on every channel
import { dietaryBadges, DIET_LABELS } from '../../lib/dietary';
import { compareMenuItems } from '../../lib/menuItemOrder';
import { getStashedTab, clearStashedTab, stashTab } from '../../lib/qrTabStorage';
import { publicRead, ensureCustomerSession } from '../../lib/publicOrderClient';
import { openTabsFromResult, chooseTrackKey, UNVERIFIED_MESSAGE, mergeResumeTab, publicOrderRefusalMessage } from '../../lib/publicOrder';
import { isMissingRpc } from '../../lib/deviceFence';
import OnlineCart from './OnlineCart';
import OnlineCheckout from './OnlineCheckout';
import OnlineItemSheet from './OnlineItemSheet';
// 5.12.125 (Combos, stage 3): a Combo built from steps, step by step, with the guest (lib/combo.js).
import OnlineComboSheet from './OnlineComboSheet';
import { comboHasSteps } from '../../lib/combo';
import { comboCartLines, newComboId, comboPicksInBasket, replaceComboLines, removeBasketLine, basketCount, dropHidden } from '../../lib/online/comboCart';
import { combosReadyOn, menuHasStepCombos } from '../../lib/online/comboReady';
import OrderTracker from './OrderTracker';
import QrCheckout from '../qr/QrCheckout';
import TabResumeScreen from '../qr/TabResumeScreen';
import JoinTabScreen from '../qr/JoinTabScreen';
import { money, moneyMinor } from '../../lib/currency';
import { COUNTER_TYPE, counterCollect, orderTypeChip } from '../../lib/counterOrder';
import { Icon, EmojiIcon } from '../../components/ServOSIcons';
import MenuHeader from '../menu/MenuHeader';
// 5.12.34 (Peter: Toast's ordering header, "we should steal this"): the ordering header block under
// the themed header, its three sheets, and the menu search. Words and rules are pure and tested in
// lib/online; the page owns the timing choice and hands it to OnlineCheckout.
import OnlineHeaderBlock, { OrderTypeSheet, OrderTimingSheet, ChangeLocationSheet, SearchIcon } from './OnlineHeaderBlock';
import { useNarrowOnline } from './useNarrowOnline';
import { buildCollectionSlots } from '../../lib/online/collectionSlots';
import { leadMinutesFor, advanceDaysFor, initialTiming, settleTiming, timingRowWords, orderTypePillWords, orderTypeChoices, locationRowParts, prepRangeWords } from '../../lib/online/orderTiming';
import { loadSiblingVenues, venueAddressLine, siblingVenueUrl } from '../../lib/online/siblingVenues';
// 5.12.35: the delivery address and coverage check happen the moment Delivery is picked
// (lib/online/deliveryCoverage.js, one quote call and one set of words shared with the checkout).
import { EMPTY_DELIVERY, deliveryAddressLine, basketMinimumWords, quoteDeliveryAddress } from '../../lib/online/deliveryCoverage';
import DeliveryAddressSheet from './DeliveryAddressSheet';
import { searchMenuRows, searchCountWords, normaliseQuery } from '../../lib/online/menuSearch';
import { customerUrl } from '../../lib/env';
import { readTheme, deriveVars, DISPLAY_FONT } from '../menu/menuTheme';

// The item sheet's theme builder lives in ./sheetTheme so the guest booking
// page's pre-order choices build exactly the same object (10 Sep 2026).
import { isLightBackground, sheetThemeFrom } from './sheetTheme';
import { activeCountry, activeRegionPack } from '../../lib/regionPack';   // 5.12.57: phone example follows the venue
import { handoffCodeFrom, hashWithoutHandoff, claimHandoff } from '../../lib/online/appHandoff.js';
import { activeText, activeWord, venueText, venueWord } from '../../lib/venueWords';   // 5.12.310: UK and US words
import { opensWords, localeString } from '../../lib/venueDates';
import { walletAvailability, openWalletPass } from '../../lib/walletLink';   // 5.12.346: Apple Wallet pass link

// closedInfo (v5.5.802) — set by CustomerBoot when the venue is CLOSED but the
// customer tapped through to browse: { reopenAt: Date|null, canOrderAhead: bool }.
// Shows a persistent closed banner, swaps the "Open now" pill, and gates checkout:
// canOrderAhead → checkout forced to a scheduled slot (no ASAP); otherwise the
// cart stays browsable but pay is disabled with the reason.
export default function OnlineSurface({ location, mode = 'online', tableId = null, tableLabel = null, closedInfo = null, counter = false, hall = null, hallShown = true, settleOnly = null }) {
  // v5.5.145: same surface drives both /?surface=online (collection/delivery)
  // and /?surface=qr&t=T5 (table-side). Mode flips a few small pieces:
  // welcome screen, sticky header chip, hero pills, checkout component,
  // default order type. Everything else (menu / cart / item sheet / cart /
  // OrderTracker / 86 awareness) is identical.
  const isQr = mode === 'qr';
  // v5.11.95 Counter collect (/counter, lib/counterOrder.js): this online page fixed on the
  // venue's Counter collect, ASAP only, no table, with the venue's name for it.
  const isCounter = !isQr && counter === true;
  const counterName = isCounter ? counterCollect(location, location).label : null;
  const opsLocationId = location.ops_location_id || location.id;
  const onlineMenuId  = location.online_menu_id || null;
  // v5.11.81 round 1: start the venue's table service rule read as the QR menu loads, so the QR
  // checkout has it by the time the guest pays (lib/db.js venueServiceRuleCached).
  useEffect(() => { if (isQr && opsLocationId) venueServiceRuleCached(opsLocationId).catch(() => {}); }, [isQr, opsLocationId]);

  const [items, setItems]           = useState([]);
  const [categories, setCategories] = useState([]);
  // v5.8.31: timed menus online. When no menu is pinned ("Use whichever menu is
  // active" in Back Office) the storefront resolves the live menu on the venue
  // clock every minute, exactly as the kiosk and till do. It used to show every
  // category regardless of schedule.
  const [rawCats, setRawCats]     = useState([]);
  const [menusRows, setMenusRows] = useState([]);
  const [allLinks, setAllLinks]   = useState([]);
  const [menuTick, setMenuTick]   = useState(0);
  const [resolvedMenuId, setResolvedMenuId] = useState(null); // the timed menu the resolver picked (null when pinned or none)
  const [eightySixIds, setEightySixIds] = useState([]); // v5.5.141: live 86 list from DB
  const [stockLevels, setStockLevels]   = useState({}); // v5.5.239: live stock counts from DB
  const [taxRates, setTaxRates]     = useState([]); // v5.5.154: UK VAT for cart breakdown
  // 8 Oct 2026 (VAT audit, Preston QR-4OGI7 booked with NO VAT): the rates have their own load
  // (lib/customerRates.js), after the session, with retries, and a state the checkouts gate on:
  // 'loading' | 'ok' | 'empty' | 'error'. ratesAttempt bumps to try again.
  const [ratesState, setRatesState] = useState('loading');
  const [ratesAttempt, setRatesAttempt] = useState(0);
  // v5.7.33: tax profiles + lines, fetched alongside taxRates.
  // v5.7.34: LIVE — the cart/checkout/QR components now compute through the
  // unified seam with the taxCtx built below (legacy venues byte-identical).
  const [taxProfiles, setTaxProfiles] = useState([]);
  const [venueDefaultTaxProfileId, setVenueDefaultTaxProfileId] = useState(null);
  // UNFILTERED category rows for the tax cascade — `categories` below is
  // menu-filtered for display, and a cart line's home category must still
  // resolve its tax profile even when another category put it on the menu.
  const [taxCatRows, setTaxCatRows] = useState([]);
  // v5.5.155: tab-resume state. resumeTab/rounds/total populated when an
  // open-tab is found in localStorage AND verified live in DB.
  // existingTab stays set after the customer taps "Add more" — QrCheckout
  // uses it to add a new round to the same payment_intent instead of
  // creating a fresh pre-auth.
  const [resumeTab, setResumeTab]     = useState(null);
  const [resumeRounds, setResumeRounds] = useState([]);
  const [resumeChecked, setResumeChecked] = useState(false);
  const [existingTab, setExistingTab] = useState(null);
  // v5.5.159: ANY open tab at this tableId — surfaced on the start
  // screen as "Settle the bill" so a customer (or anyone) can close
  // the tab even when the original phone isn't around.
  const [tableTabs, setTableTabs]     = useState([]);
  const [pickedTableTab, setPickedTableTab] = useState(null);
  // v5.5.716: this device passed the join-code gate (or is the tab opener) for the table's open tab.
  const [joined, setJoined] = useState(false);
  const [justOpenedCode, setJustOpenedCode] = useState(null); // show the opener their code after opening
  const [branding, setBranding]     = useState(null);
  const [defaultImage, setDefaultImage] = useState(null);   // v5.9.55: venue logo for products without a photo
  const [showKcal, setShowKcal] = useState(false);          // v5.11.93: the venue's Show calories setting
  const [instGroupDefs, setInstGroupDefs] = useState([]); // from config_pushes snapshot — there's no instruction_groups DB table
  const [loading, setLoading]       = useState(true);
  const [openItem, setOpenItem]     = useState(null);
  // 5.12.125: a Combo built from steps is offered once the server values its picks (SQL 20261217a),
  // and a Combo in the basket can be opened again to change it (its comboId).
  const [combosReady, setCombosReady] = useState(false);
  const [comboEdit, setComboEdit]   = useState(null);
  const [showCart, setShowCart]     = useState(false);
  const [showCheckout, setShowCheckout] = useState(false);
  const [confirmation, setConfirmation] = useState(null); // { id, when, type }
  const [trackerRef, setTrackerRef] = useState(null); // shows OrderTracker for this ref
  // Database fence stage 1 (contract C3): the key the tracker is read with (tracking token,
  // QR tab card payment id, or last 4 digits of an old link), and the "venue will confirm
  // your payment" note for an order placed without proof of payment.
  const [trackKey, setTrackKey] = useState(null);
  const [unverifiedNotice, setUnverifiedNotice] = useState(null);
  // Fix round (C17): the page keeps checking an unproven payment in the background
  // (publicOrderClient startPaymentVerification); once it is proven the notice goes.
  useEffect(() => {
    const onVerified = (e) => { if (!trackerRef || e?.detail?.ref === trackerRef) setUnverifiedNotice(null); };
    window.addEventListener('rpos-public-payment-verified', onVerified);
    return () => window.removeEventListener('rpos-public-payment-verified', onVerified);
  }, [trackerRef]);
  const [paymentNotice, setPaymentNotice] = useState(''); // 'cancel' | 'verify_failed' | ''
  // v5.5.145: QR mode skips the welcome/order-type picker — table-side is
  // always dine-in. Online mode keeps the existing welcome flow.
  const [orderType, setOrderType]   = useState(isQr ? 'dine-in' : (counter === true ? COUNTER_TYPE : null));
  // 5.12.34: the ordering header block's state. The timing choice (ASAP or Schedule for later,
  // with the slot) is THE page's and is passed into OnlineCheckout, so step 1 starts on it and a
  // change there updates the header. A closed venue taking orders ahead starts on Schedule.
  const [timing, setTiming] = useState(() => initialTiming({ orderAheadOnly: !!closedInfo }));
  const [sheet, setSheet] = useState(null);               // 'type' | 'timing' | 'location' | 'address' | null
  const [siblings, setSiblings] = useState([]);           // the company's other venues with online ordering on
  const [opsVenueRow, setOpsVenueRow] = useState(null);   // ops locations row: address + receipt_branding (the address fallback chain)
  // 5.12.35: THE delivery address { address1, postcode, geo, quote }. Filled by the address sheet
  // when Delivery is picked, handed to OnlineCheckout as a controlled prop (its step 1 starts with
  // it filled and an edit there updates the header). The type becomes Delivery only once the
  // venue has said it delivers there.
  const [delivery, setDelivery] = useState(EMPTY_DELIVERY);
  const [search, setSearch] = useState('');
  const [searchOpen, setSearchOpen] = useState(false);    // phone: the search icon expanded
  const narrow = useNarrowOnline();
  const [showLoyalty, setShowLoyalty] = useState(false);
  const [loyalty, setLoyalty]       = useState(null); // { phone, verified, customer?, loyalty?, giftCards?, stampCards?, token? }
  const [cart, setCart]             = useState([]);
  const [activeAllergens, setActiveAllergens] = useState([]); // user-picked filters
  const [showAllergyPicker, setShowAllergyPicker] = useState(false);
  // v5.11.81 (channel parity round 2): the venue's menu text in the guest's language, as on the
  // kiosk (menu_translations, lib/menuText.js). The browser's language picks it when the venue has
  // that language; the pill switches back to English. Only what is SHOWN changes: the basket, the
  // order, the kitchen and the receipt keep the English, as on the kiosk.
  useMenuText();
  const [menuLangOffer, setMenuLangOffer] = useState(null);   // the guest's language, when the venue has it
  const [menuLang, setMenuLang] = useState('en');
  useEffect(() => {
    let alive = true;
    const want = customerMenuLang(typeof navigator !== 'undefined' ? (navigator.languages || [navigator.language]) : []);
    if (!want || !opsLocationId || !supabase) return undefined;
    (async () => {
      await ensureCustomerSession().catch(() => null);
      const rows = await loadMenuTranslationRows(supabase, opsLocationId, want);
      if (!alive || !Array.isArray(rows) || !rows.length) return;
      setMenuLangOffer({ lang: want, rows });
      setMenuLang(want);
    })();
    return () => { alive = false; };
  }, [opsLocationId]);
  // The menu text store is one for the page: in a food hall only the kitchen on screen sets it
  // (the others are mounted out of sight for the hall search and must not overwrite it).
  const langOwner = !hall || hallShown;
  const langOwnerRef = useRef(langOwner);
  useEffect(() => { langOwnerRef.current = langOwner; if (langOwner) applyMenuLang(menuLang, menuLangOffer); }, [langOwner, menuLang, menuLangOffer]);
  useEffect(() => () => { if (langOwnerRef.current) applyMenuLang('en', null); }, []);
  const allOrderTypes = useMemo(() => {
    const arr = [{ id: 'collection', label: venueWord('Collection', location), icon: 'takeaway', desc: 'Pick up at the venue' }];
    if (location.online_delivery_enabled) arr.push({ id: 'delivery', label: 'Delivery', icon: 'bike', desc: 'Brought to your door' });
    return arr;
  }, [location.online_delivery_enabled]);

  // Once we've loaded menu data, work out the allergen vocabulary
  // v5.11.81: read through the kiosk's allergen ids (lib/kioskAllergens.js), so 'Dairy' and
  // 'milk' are one choice and match each other, as on the kiosk.
  const knownAllergens = useMemo(() => {
    const set = new Set();
    (items || []).forEach(i => itemAllergenIds(i).forEach(a => a && set.add(a)));
    return [...set].sort();
  }, [items]);

  // ── v5.5.155: QR open-tab resume via localStorage ───────────────────────
  // On mount, if QR mode + a tab is stashed for this slug+table, fetch all
  // open rounds keyed by the stashed payment_intent_id. If still open in
  // the DB, render the TabResumeScreen; otherwise clear the stale stash.
  useEffect(() => {
    if (!isQr || !location.online_slug || !tableId || !supabase) {
      setResumeChecked(true);
      return;
    }
    let alive = true;
    (async () => {
      // v5.5.159: also list ANY open tab at this tableId (not just the
      // localStorage match). Lets the start screen offer "Settle bill".
      try {
        // Database fence stage 1 (contract C4, gaps G4 and G17): qr_table_open_tabs returns
        // opaque handles only (no card payment ids, names or codes).
        // FENCE STAGE 1 FALLBACK: the direct read below runs only while it does not exist.
        const openRes = await publicRead('qr_table_open_tabs',
          { p_location_id: String(opsLocationId), p_table_id: String(tableId) },
          () => supabase
            .from('order_queue')
            .select('ref, status, items, total, customer, location_id, created_at')
            .eq('location_id', opsLocationId)
            .eq('source', 'qr')
            .neq('status', 'collected')
            .filter('customer->>tableId', 'eq', String(tableId))
            .filter('customer->>tab_open', 'eq', 'true'));
        if (alive && !openRes.legacy && !openRes.error) setTableTabs(openTabsFromResult(openRes.data));
        const anyTabs = openRes.legacy ? openRes.data : null;
        if (alive && Array.isArray(anyTabs) && anyTabs.length) {
          // Pool by payment_intent_id (one card per tab even if multiple rounds)
          const byPi = {};
          anyTabs.forEach(r => {
            const pi = r.customer?.payment_intent_id;
            if (!pi) return;
            if (!byPi[pi]) byPi[pi] = {
              payment_intent_id: pi,
              processor: 'adyen',
              tab_ref: r.customer?.tab_ref || r.ref,
              table_label: r.customer?.tableLabel || tableLabel || tableId,
              pre_auth_amount: Number(r.customer?.pre_auth_amount || 0),
              tab_join_code: r.customer?.tab_join_code || null,   // v5.5.716: join-code gate
              opened_at: r.customer?.tab_opened_at || r.created_at,
              rounds: [],
              total: 0,
            };
            byPi[pi].rounds.push(r);
            byPi[pi].total += Number(r.total || 0);
            if (!byPi[pi].tab_join_code && r.customer?.tab_join_code) byPi[pi].tab_join_code = r.customer.tab_join_code;
          });
          setTableTabs(Object.values(byPi));
        }
      } catch (e) { /* swallow — non-blocking */ }

      const stashed = getStashedTab(location.online_slug, tableId);
      if (!stashed?.payment_intent_id) { if (alive) setResumeChecked(true); return; }
      try {
        // Database fence stage 1 (contract C5): qr_tab_rounds, keyed to the tab's card payment
        // id this phone stashed when it opened (or joined) the tab. NULL means the tab closed.
        const rr = await publicRead('qr_tab_rounds',
          { p_location_id: String(opsLocationId), p_payment_intent_id: String(stashed.payment_intent_id) },
          // FENCE STAGE 1 FALLBACK: today's direct read of the rounds (all share
          // customer.payment_intent_id; status != 'collected' = still open).
          () => supabase
            .from('order_queue')
            .select('ref, status, items, total, customer, location_id')
            .eq('location_id', opsLocationId)
            .eq('source', 'qr')
            .neq('status', 'collected')
            .filter('customer->>payment_intent_id', 'eq', stashed.payment_intent_id));
        if (!alive) return;
        if (rr.legacy) {
          if (rr.error || !rr.data?.length) {
            // Tab no longer open: clear the stale stash
            clearStashedTab(location.online_slug, tableId);
          } else {
            setResumeTab(stashed);
            setResumeRounds(rr.data);
          }
        } else if (rr.error) {
          // Unknown (network): keep the stash, the customer can reload.
          console.warn('[OnlineSurface] resume check failed:', rr.error.message);
        } else if (!rr.data || !rr.data.tab) {
          clearStashedTab(location.online_slug, tableId);
        } else {
          // Fence C16: qr_tab_rounds returns the table code only to the opener and members;
          // the code the stash holds is kept (the resume screen shows it).
          setResumeTab(mergeResumeTab(stashed, rr.data.tab));
          setResumeRounds(Array.isArray(rr.data.rounds) ? rr.data.rounds : []);
        }
      } catch (e) { console.warn('[OnlineSurface] resume check failed:', e?.message); }
      finally { if (alive) setResumeChecked(true); }
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isQr, location.online_slug, tableId, opsLocationId]);

  // ── Track-an-existing-order via shareable URL ────────────────────────────
  // Customers can return any time via ?track=OL-ABC12&p=1234 (last-4 digits
  // of the phone they used to place the order). On match we render the
  // OrderTracker; on mismatch we ignore the params so the page renders
  // normally — the URL is shareable but a wrong p doesn't error in front
  // of the customer.
  // 19 Nov 2026: opened from the customer app as a signed in member (#app=<code> in the fragment,
  // src/lib/online/appHandoff.js). The code is swapped for a member token at the gateway and the
  // member's summary is read the way a code sign in reads it; a refused code just shows the normal
  // page. The fragment is cleared once used so a reload or a share never carries it.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const code = handoffCodeFrom(window.location.hash);
    if (!code) return;
    const strip = () => { try { window.history.replaceState(null, '', window.location.pathname + window.location.search + hashWithoutHandoff(window.location.hash)); } catch { /* read only history */ } };
    (async () => {
      const base = import.meta.env.VITE_SUPABASE_URL;
      const state = await claimHandoff({
        fetchFn: (...a) => fetch(...a),
        gatewayUrl: `${base}/functions/v1/customer-app`,
        otpUrl: `${base}/functions/v1/loyalty-otp`,
        anonKey: import.meta.env.VITE_SUPABASE_ANON_KEY,
        code,
        locationId: opsLocationId ? String(opsLocationId) : null,
      });
      strip();
      if (state) setLoyalty(state);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opsLocationId]);

  useEffect(() => {
    const url = new URL(window.location.href);
    const trackRef = url.searchParams.get('track');
    const p4       = url.searchParams.get('p');
    const tok      = url.searchParams.get('t');
    if (!trackRef || (!p4 && !tok) || !supabase) return;
    (async () => {
      try {
        // Database fence stage 1 (contract C3): order_track_check with the tracking token
        // (?t=) or, for old links, the last 4 phone digits (?p=, throttled on the server).
        const key = tok || String(p4 || '').replace(/\D/g, '').slice(-4);
        if (!key || !opsLocationId) return;
        const gate = await supabase.rpc('order_track_check', { p_location_id: String(opsLocationId), p_ref: String(trackRef), p_key: key });
        if (!gate.error) {
          if (gate.data === true) { setTrackKey(key); setTrackerRef(trackRef); }
          return;
        }
        if (!isMissingRpc(gate.error) || !p4) return;
        // FENCE STAGE 1 FALLBACK: today's last 4 digits gate, only while order_track_check
        // does not exist.
        // v5.5.830 SECURITY: this gate used to SELECT the customer block and compare
        // the last 4 digits in client JS — so the full phone number was already on the
        // wire before the check, and the check could simply be skipped. It was also
        // unscoped by location, and refs collide across venues (store/index.js:5019).
        // Now: filter by location, never select `customer`, and let the DB do the
        // match so no PII is returned on a failed attempt.
        const digits = String(p4).replace(/\D/g, '').slice(-4);
        if (!digits || !opsLocationId) return;
        const { data, error } = await supabase
          .from('order_queue').select('ref')
          .eq('ref', trackRef)
          .eq('location_id', opsLocationId)
          .filter('customer->>phone', 'like', `%${digits}`)
          .maybeSingle();
        if (error || !data) return;
        setTrackKey(digits);
        setTrackerRef(trackRef);
      } catch (e) { console.warn('[OnlineSurface] track lookup failed:', e?.message); }
    })();
  }, []);

  // ── Load menu + branding from OPS DB ─────────────────────────────────────
  useEffect(() => {
    let alive = true;
    (async () => {
      console.log('[OnlineSurface] load start', { opsLocationId, onlineMenuId });
      if (!opsLocationId || !supabase) { setLoading(false); return; }
      try {
        // 8 Oct 2026: the session FIRST, as CateringSurface has always done. Every read below is
        // fenced by a policy; a read that goes out before the anonymous sign in finishes gets
        // whatever the policy shows a stranger (for tax_rates that was an EMPTY list, which is how
        // Preston QR-4OGI7 was booked with no VAT). A failed sign in is not fatal here: the
        // public reads still answer, and the rates loader records that it had no session.
        await ensureCustomerSession();   // 8 Oct 2026
        if (!alive) return;
        // Each query independent — wrap in Promise.allSettled so a single
        // failure (e.g. missing instruction_groups table) doesn't kill
        // the whole load. Instruction defs come from the config_pushes
        // snapshot since there's no dedicated DB table for them.
        const [iRes, cRes, lRes, mRes, pRes, eRes, sRes, tpRes, tlRes, menusRes] = await Promise.allSettled([
          // v5.11.81: every row, page by page. One read stops at the Data API's 1,000 row cap, so a
          // venue with a bigger menu silently lost the rest of its products here.
          readAllRows(() => supabase.from('menu_items').select('*')
            .eq('location_id', opsLocationId).eq('archived', false).order('sort_order').order('id'))
            .then((r) => (r.rows ? { data: r.rows } : { data: null, error: r.error })),
          supabase.from('menu_categories').select('*')
            .eq('location_id', opsLocationId).order('sort_order'),
          // v5.7.34: default_tax_profile_id rides the branding read — the venue
          // default the reviewer flagged missing (cascade step 4 on this surface).
          // 5.12.34: address too, for the header block ("Collection from <address>", the group page's chain).
          supabase.from('locations').select('receipt_branding, default_tax_profile_id, pos_settings, address')
            .eq('id', opsLocationId).maybeSingle(),
          // v5.11.81: the pinned menu's links are read with every other menu's below (the pin now
          // goes through the shared resolver, lib/channelMenu.js storefrontMenuId).
          Promise.resolve({ data: null }),
          // v5.5.891: select ONLY the instruction defs — the full snapshot is the entire menu
          // (~13KB+ per row) and this was downloaded on every storefront first load just to
          // read one array.
          supabase.from('config_pushes').select('snapshot->instructionGroupDefs')
            .eq('location_id', opsLocationId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
          // v5.5.141: live 86 list — manual operator 86s + auto-86s when
          // dailyCounts.remaining hits 0 both land in this table.
          supabase.from('eighty_six').select('item_id').eq('location_id', opsLocationId),
          // v5.5.154: tax rates used to ride here. 8 Oct 2026: they have their own load below
          // (loadCustomerRates), after the session and with retries, so an empty answer can
          // never be mistaken for "no rates" and sold on.
          // v5.5.239: stock levels for remaining-count display + availability check
          supabase.from('stock_levels').select('item_id, par, remaining').eq('location_id', opsLocationId),
          // v5.7.33: tax profiles + lines (anon SELECT), delivery only - unused
          // by any calculation today. Category assignments already ride the
          // menu_categories select('*') above (tax_profile_id), and item
          // assignments the menu_items select('*') - both stay raw snake here.
          supabase.from('tax_profiles').select('*').eq('location_id', opsLocationId).order('sort_order'),
          supabase.from('tax_profile_lines').select('*').eq('location_id', opsLocationId).order('sort_order'),
          // v5.8.31: the venue's menus, for schedule resolution when none is pinned.
          supabase.from('menus').select('*').eq('location_id', opsLocationId).order('sort_order'),
        ]);
        if (!alive) return;
        // v5.11.93 (multi site stock Drop 2): the stock facts laid over the products (the allergens
        // the recipe at this site adds, kcal); a failed facts read keeps the typed rows.
        const itemsData      = await withFacts(supabase, opsLocationId, iRes.value?.data || []);
        if (!alive) return;
        const categoriesData = cRes.value?.data || [];
        const linksData      = mRes.value?.data || null;
        const brandingData   = lRes.value?.data?.receipt_branding || null;
        setDefaultImage(resolveDefaultProductImage(lRes.status === 'fulfilled' ? lRes.value?.data?.pos_settings : null));
        setOpsVenueRow(lRes.status === 'fulfilled' ? (lRes.value?.data || null) : null);
        setShowKcal(venueShowsCalories(lRes.status === 'fulfilled' ? lRes.value?.data?.pos_settings : null));
        const snap           = pRes.value?.data || null; // v5.5.891: row IS { instructionGroupDefs } now

        // The menu filter (home menu, links, sub categories follow their parent; the POS rule) is
        // applied by the resolver effect below, for a pinned menu too (v5.11.81).
        const cats = categoriesData;
        void linksData;
        console.log('[OnlineSurface] fetch results', {
          items: itemsData.length, categories: cats.length,
          configPushFound: !!snap, instructionGroupDefs: snap?.instructionGroupDefs?.length || 0,
          itemsErr: iRes.reason?.message || iRes.value?.error?.message,
          catsErr:  cRes.reason?.message || cRes.value?.error?.message,
          linksErr: mRes.reason?.message || mRes.value?.error?.message,
        });
        // v5.8.31: links for EVERY menu at the venue (the links table has no venue
        // column, so it is keyed by the menu ids just fetched). v5.11.81: read for a pinned menu
        // too (the pin goes through the resolver, which needs every menu's links to know which
        // menus are empty), page by page (a big venue can hold more than 1,000 links), and when
        // the menus could not be read, the pin's own links, so a pin still filters as before.
        const menusData = (menusRes?.value?.data || []).filter(m => m && m.is_active !== false);
        let linksAll = [];
        const linkMenuIds = menusData.length ? menusData.map(m => m.id) : (onlineMenuId ? [onlineMenuId] : []);
        if (linkMenuIds.length) {
          try {
            const la = await readAllRows(() => supabase.from('menu_category_links').select('menu_id, category_id').in('menu_id', linkMenuIds).order('menu_id').order('category_id'));
            linksAll = la.rows || [];
          } catch { /* fall back to showing everything */ }
          if (!alive) return;
        }
        setItems(itemsData);
        setCategories(cats);
        setRawCats(categoriesData);
        setMenusRows(menusData);
        setAllLinks(linksAll);
        setTaxCatRows(categoriesData);   // v5.7.34: unfiltered, for the tax cascade
        setVenueDefaultTaxProfileId(lRes.value?.data?.default_tax_profile_id ?? null);
        setBranding(location.online_branding || brandingData);
        setInstGroupDefs(Array.isArray(snap?.instructionGroupDefs) ? snap.instructionGroupDefs : []);
        setEightySixIds((eRes.value?.data || []).map(r => r.item_id));
        // v5.7.33: assemble profiles + lines into the store shape (one shared
        // normaliser). Both reads must succeed - never keep line-less profiles.
        if (Array.isArray(tpRes.value?.data) && Array.isArray(tlRes.value?.data)) {
          setTaxProfiles(assembleTaxProfiles(tpRes.value.data, tlRes.value.data));
        }
        // v5.5.239: stock levels — build { itemId: { par, remaining } } map
        const stockData = sRes.value?.data || [];
        if (stockData.length) {
          const counts = {};
          stockData.forEach(r => { counts[r.item_id] = { par: r.par, remaining: r.remaining }; });
          setStockLevels(counts);
        }
      } catch (e) {
        console.warn('[OnlineSurface] load failed:', e?.message, e);
      } finally {
        if (alive) setLoading(false);
      }
    })();

    // v5.5.141: subscribe to eighty_six realtime so the customer's menu
    // page reflects 86s in real time (operator 86s an item mid-browse →
    // it greys out instantly without a refresh). Same channel pattern the
    // operator-side realtime.js uses, scoped to this location.
    let e86chan = null;
    if (supabase && opsLocationId) {
      e86chan = supabase.channel(`online-86:${opsLocationId}`)
        .on('postgres_changes', {
          event: '*', schema: 'public', table: 'eighty_six',
          filter: `location_id=eq.${opsLocationId}`,
        }, (payload) => {
          if (!alive) return;
          const id = payload.new?.item_id || payload.old?.item_id;
          if (!id) return;
          if (payload.eventType === 'INSERT') {
            setEightySixIds(prev => prev.includes(id) ? prev : [...prev, id]);
          } else if (payload.eventType === 'DELETE') {
            setEightySixIds(prev => prev.filter(x => x !== id));
          }
        }).subscribe();
    }

    // v5.5.239: subscribe to stock_levels realtime so counts update live
    let stockChan = null;
    if (supabase && opsLocationId) {
      stockChan = supabase.channel(`online-stock:${opsLocationId}`)
        .on('postgres_changes', {
          event: '*', schema: 'public', table: 'stock_levels',
          filter: `location_id=eq.${opsLocationId}`,
        }, (payload) => {
          if (!alive) return;
          const row = payload.new || payload.old;
          const itemId = row?.item_id;
          if (!itemId) return;
          if (payload.eventType === 'DELETE') {
            setStockLevels(prev => { const n = { ...prev }; delete n[itemId]; return n; });
          } else {
            setStockLevels(prev => ({
              ...prev, [itemId]: { par: payload.new.par, remaining: payload.new.remaining },
            }));
          }
        }).subscribe();
    }

    return () => {
      alive = false;
      if (e86chan && supabase) supabase.removeChannel(e86chan);
      if (stockChan && supabase) supabase.removeChannel(stockChan);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opsLocationId, onlineMenuId]);

  // 8 Oct 2026: the venue's tax rates, loaded on their own (lib/customerRates.js): the session
  // is awaited first, an error or an empty list is read again, and the result is a STATE the
  // checkouts gate payment on, never a silent []. ratesAttempt re-runs it (Try again).
  useEffect(() => {
    let alive = true;
    if (!opsLocationId || !supabase) return undefined;
    setRatesState('loading');
    (async () => {
      const r = await loadCustomerRates({
        waitForSession: ensureCustomerSession,
        // v5.5.154: the columns calculateOrderTax needs; inactive rates are dropped by the loader.
        readRates: () => supabase.from('tax_rates').select('id, name, rate, type, active, is_default').eq('location_id', opsLocationId),
      });
      if (!alive) return;
      if (r.status === 'ok') setTaxRates(r.rates);
      setRatesState(r.status);
      if (r.status !== 'ok') console.warn('[OnlineSurface] tax rates not loaded:', r.status, r.error?.message);
    })();
    return () => { alive = false; };
  }, [opsLocationId, ratesAttempt]);
  const retryRates = () => setRatesAttempt(n => n + 1);

  // 5.12.34: the company's other venues for Change location, read the way the group landing page
  // (GroupOrderSurface.jsx) reads them: the customer's own platform client, then the ops address
  // chain. [] on any failure, so the link simply does not show. QR and the counter link never
  // switch venue.
  useEffect(() => {
    if (isQr || isCounter || !location?.company_id) return undefined;
    let alive = true;
    (async () => {
      await ensureCustomerSession().catch(() => null);
      const list = await loadSiblingVenues({ platformSupabase, supabase, companyId: location.company_id, currentId: location.id });
      if (alive) setSiblings(list);
    })();
    return () => { alive = false; };
  }, [isQr, isCounter, location?.company_id, location?.id]);

  // v5.8.31: follow the timed menus. The ONE shared resolver (src/lib/menus/
  // resolveActiveMenu.js, the till's chain: schedule on the venue clock, then
  // priority with the default breaking ties, then default, empty menus
  // skipped), re-run every minute so breakfast drops off and lunch appears
  // without a reload.
  // v5.11.81 (channel parity round 2): a pinned online_menu_id goes through the SAME resolver as
  // the pin of a till or kiosk (lib/channelMenu.js storefrontMenuId): on schedule it is the menu,
  // off schedule the venue's default menu takes over, a pin to a switched off or empty menu is
  // ignored. It bypassed the resolver, so a Bar menu pinned for 16:00 to 23:00 showed its prices
  // online at 10:00 while the till and kiosk were on the default menu.
  useEffect(() => { const t = setInterval(() => setMenuTick(n => n + 1), 60_000); return () => clearInterval(t); }, []);
  useEffect(() => {
    const active = storefrontMenuId({ menus: menusRows, categories: rawCats, links: allLinks, pinnedMenuId: onlineMenuId, timezone: location?.timezone });
    setResolvedMenuId(active || null);        // pricing follows the same menu the categories do
    // Never blank: categoriesOnMenu falls back to every category rather than an empty page.
    setCategories(categoriesOnMenu(rawCats, allLinks, active));
  }, [onlineMenuId, menusRows, allLinks, rawCats, menuTick, location?.timezone]);

  // Pricing: every surface prices like the till, so this is the till's own
  // resolver (src/lib/menuPricing.js resolveItemPrice) with this surface's
  // channel and menu. Menu = the pinned online_menu_id when Back Office pinned
  // one, else the timed menu resolved above. Channel = the order type in use:
  // 'collection' or 'delivery' online, 'dine-in' at a QR table (resolveItemPrice
  // maps 'dine-in' to the dineIn key). Precedence, the till's:
  //   tier[channel] > tier.all > tier.base > pricing[channel] > pricing.base > legacy price
  // So a Provo collection order for Half charges 3.02 (its collection price)
  // with no tier, and 1.23 under the Bar tier, the numbers the till charges.
  // Card, sheet, cart line, checkout totals and the order_queue line price all
  // come from this one function (addToCart writes priceFor(item) as l.price and
  // every checkout reads l.price), so the customer sees one number throughout.
  // Catering keeps its own base rule and does not use this.
  // v5.11.81: the pin is resolved above with every other menu (it is no longer used as is).
  const effectiveMenuId = resolvedMenuId;
  // v5.11.81: the order type the cards are priced for is never a missing one (resolveItemPrice
  // reads dine in for that): the one picked, else the first the venue offers (lib/channelMenu.js).
  const priceType = storefrontPriceType(orderType, { isQr, orderTypes: allOrderTypes });
  const priceFor = (it) => resolveItemPrice(it, priceType, effectiveMenuId);

  // v5.11.81 (channel parity round 2): THE LINE KEEPS ITS PRICE, the till's rule
  // (lib/channelMenu.js). The basket reprices ONLY when the order type changes, at the menu on now,
  // as the till's setOrderType does. A timed menu flipping at the minute tick, or a menu row
  // re read, no longer moves a line already in the basket (it did here and on QR, while the till
  // kept the price). Each line carries the menu it was priced on (l.menuId), so the server values
  // it on that menu. A line the new order type does not sell (Back Office "Visible on",
  // Delivery off) is taken out with a message.
  // History: reprice the cart whenever the channel or the menu changes, mirroring the
  // till (store.setOrderType reprices the open order with the active menu).
  // addToCart snapshots l.price at add time; before this nothing ever touched
  // it again, so a customer who added Half at Collection (3.02), tapped the
  // header pill and picked Delivery saw every card at 2.85 while the cart
  // line, the checkout subtotal, the Adyen amount and the
  // order_queue line price all still carried 3.02. The same happened when a
  // timed menu flipped at the minute tick under a cart that already had lines.
  // Online lines keep modifiers in l.mods with their own prices, so a plain
  // unit-price swap is the whole reprice. Lines whose row is no longer in
  // items are left as they are. The mapping is pure (repriceCartLines) and
  // returns the same line objects when nothing changed, so React state only
  // moves when a price actually did.
  const pricedTypeRef = useRef(orderType);
  useEffect(() => {
    if (!orderType || pricedTypeRef.current === orderType) return;
    pricedTypeRef.current = orderType;
    const channel = isQr ? 'qr' : 'online';
    const byId = new Map((items || []).map(i => [i.id, i]));
    // A line this order type does not sell: its row (or a size's product) is switched off here.
    const hidden = (l) => {
      const row = byId.get(l.itemId);
      if (!row) return false;
      const parent = row.parent_id ? byId.get(row.parent_id) : null;
      // 5.12.115 (lib/soldAs.js): or it is not sold on this order type at all (wine, on a collection).
      // 5.12.125: a Combo's pick follows its Combo; a pick not sold on this order type takes the Combo out.
      if (l.comboRole === 'pick' && l.comboId) return !isSoldAs(row, isQr ? 'dine-in' : orderType, byId) || optionHiddenOn(row, 'online', orderType);
      return !channelVisible(row, channel, orderType, { comboSteps: combosReady }) || (!!parent && !channelVisible(parent, channel, orderType, { comboSteps: combosReady })) || !isSoldAs(row, isQr ? 'dine-in' : orderType, byId);
    };
    // Worked out from this render's basket, so the message never depends on when React runs the update.
    // 5.12.125: a Combo goes whole (lib/online/comboCart.js dropHidden), never a pick on its own.
    const gone = dropHidden(cart, hidden).gone;
    setCart(c => {
      const kept = dropHidden(c, hidden).kept;
      const next = repriceCartLines(kept, items, orderType, effectiveMenuId, { stampMenu: true });
      return next.length !== c.length || next.some((l, i) => l !== c[i]) ? next : c;
    });
    if (gone.length) setTimeout(() => alert(`Not available for ${orderType === 'delivery' ? 'delivery' : 'this order'}, taken out of your ${venueWord('basket', location)}: ${gone.join(', ')}.`), 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [orderType]);

  // 5.12.125: a menu with a Combo built from steps asks once whether the server values its picks
  // (SQL 20261217a). Until it says yes such a Combo stays off this page, as in 5.12.123. 5.12.126:
  // QR at the table asks too.
  useEffect(() => {
    if (combosReady || !menuHasStepCombos(items)) return undefined;
    let alive = true;
    combosReadyOn(supabase).then((yes) => { if (alive && yes) setCombosReady(true); });
    return () => { alive = false; };
  }, [items, combosReady]);

  const theme = useMemo(() => sheetThemeFrom(branding, location.name), [branding, location.name]);

  // Themeable menu (prototype design system): brand-colour palette as CSS vars + themed header.
  const mt = useMemo(() => readTheme(branding), [branding]);
  const vars = useMemo(() => deriveVars(mt.brandColor, mt.bodyBg), [mt.brandColor, mt.bodyBg]);

  // v5.5.802: closed-browse mode — persistent banner + checkout gating.
  const tzOnline = location.timezone || 'Europe/London';
  const reopenShort = useMemo(() => (closedInfo?.reopenAt
    ? opensWords(closedInfo.reopenAt, tzOnline, location.currency, 'short').replace(',', '')
    : null), [closedInfo, tzOnline, location.currency]);
  const browseOnly = !!(closedInfo && !closedInfo.canOrderAhead);
  // Measured so the sticky category header can sit just below the banner.
  const [noticeH, setNoticeH] = useState(0);
  // 5.12.330 FOOD HALL: the hall's own bar (back to all kitchens) sits above this menu, so the
  // menu's scroll frame starts under it.
  const hallTop = Math.max(0, Number(hall?.top) || 0);
  const closedNotice = closedInfo ? (
    <div ref={el => { if (el && el.offsetHeight !== noticeH) setNoticeH(el.offsetHeight); }} style={{
      position: 'sticky', top: 0, zIndex: 40, background: '#1a1310', color: '#fff',
      padding: '9px 14px', textAlign: 'center', fontSize: 13, fontWeight: 700, lineHeight: 1.45,
      borderBottom: '2px solid var(--brand)',
    }}>
      <Icon name="moon" size={14} style={{ display: 'inline-block', verticalAlign: '-0.15em', marginRight: 6 }} />Closed{reopenShort ? <> — opens <b>{reopenShort}</b></> : ''}
      {closedInfo.canOrderAhead ? ' · you can order ahead' : ' · browsing only'}
    </div>
  ) : null;

  // 5.12.167: the top categories in the live menu's own order (lib/menuCategoryOrder.js).
  const topCategories = useMemo(
    () => sortCategoriesForMenu((categories || []).filter(c => !c.parent_id), menuById(menusRows, resolvedMenuId)),
    [categories, menusRows, resolvedMenuId]
  );

  // Children index — used to detect variant parents and show "from £X"
  // (cheapest child) instead of the parent's £0 base price.
  const childrenByParent = useMemo(() => {
    const map = {};
    (items || []).forEach(i => {
      if (i.parent_id) {
        if (!map[i.parent_id]) map[i.parent_id] = [];
        map[i.parent_id].push(i);
      }
    });
    return map;
  }, [items]);

  const variantInfo = (item) => {
    const kids = childrenByParent[item.id];
    if (!kids?.length) return null;
    const prices = kids
      .map(k => priceFor(k))
      .filter(p => p > 0);
    return { kids, fromPrice: prices.length ? Math.min(...prices) : 0 };
  };

  // 2 Oct 2026 (Coffee Boy Leeds, Peter: "anything in sub categories is not
  // showing on the online menu"): a section is its top level category PLUS its
  // sub categories, the till's rule. It used to match the top level id only, so
  // Latte (in Coffee, under Hot/Iced Coffee) was in no section and the section
  // itself was dropped as empty. Sub categories come from rawCats (every venue
  // category): they follow their parent onto a menu, as on the till. Online and
  // QR both use this (same surface). The rule lives in lib/onlineMenuTree.js.
  const sectionTrees = useMemo(() => onlineSectionTrees(topCategories, rawCats), [topCategories, rawCats]);
  // v5.11.81 (channel parity round 2): the Back Office "Visible on" switches mean the same on every
  // channel (lib/channelMenu.js channelVisible): Online off hides a product here and on QR (QR has
  // no switch of its own), Delivery off hides it from a delivery order. They were ignored here.
  // ALLERGENS ARE MARKED, NEVER HIDDEN, the kiosk's rule (Peter's kiosk decision 11): a product
  // that contains an allergen the guest asked to avoid stays on the menu, dimmed with what it
  // contains (ItemCard), and its sheet says so before it is added. This page hid it, so a guest
  // could not see what they could not have and the same menu read differently on each channel.
  const visibleChannel = isQr ? 'qr' : 'online';
  const itemsForCat = (catId) => (items || []).filter(i => {
    if (i.parent_id || i.archived || i.sold_alone === false) return false;
    if (!channelVisible(i, visibleChannel, priceType, { comboSteps: combosReady })) return false;
    if (!isSoldAs(i, priceType, items)) return false;   // 5.12.115 (lib/soldAs.js): not sold on this order type
    if (!itemInSection(i, sectionTrees.get(catId) || catId)) return false;
    return true;
  }).sort(compareMenuItems);   // v5.11.111: position, then creation order, the one rule every screen uses
  const unsafeFor = (item, kids) => unsafeAllergenIds(item, activeAllergens, kids);

  // ── Cart math ────────────────────────────────────────────────────────────
  const cartCount = basketCount(cart);   // 5.12.125: a Combo counts once, never once per pick
  const cartTotal = cart.reduce((s, l) => {
    const unit = l.price + (l.mods || []).reduce((m, x) => m + (Number(x.price) || 0), 0);
    return s + unit * (l.qty || 1);
  }, 0);

  // v5.7.34: the unified seam's tax context — this surface's own fetches
  // (profiles + raw tax_profile_id columns + venue default) in one object.
  const taxCtx = useMemo(() => buildLocalTaxCtx({
    taxProfiles, menuItems: items, menuCategories: taxCatRows,
    venueDefaultProfileId: venueDefaultTaxProfileId, taxRates,
  }), [taxProfiles, items, taxCatRows, venueDefaultTaxProfileId, taxRates]);
  // 8 Oct 2026: may payment open? null when the rates are in (or this venue has none to have);
  // otherwise the plain words the checkouts show. A menu that names rates the page did not get
  // is a failed load, whatever the read answered (lib/customerRates.js ratesGate).
  const vatGate = useMemo(() => ratesGate({ ratesState, expectsRates: venueExpectsRates(items), hasTaxConfig: taxCtxHasConfig(taxCtx) }), [ratesState, items, taxCtx]);
  // 5.12.327 FOOD HALL: inside a hall page this venue's basket is one part of the hall's basket.
  // The page is told what is in it and how it is priced; the hall pays for every venue at once.
  const hallReport = hall?.report;
  const hallVenueId = location?.ops_location_id || location?.id || null;
  useEffect(() => {
    if (!hallReport || !hallVenueId) return;
    hallReport(hallVenueId, { cart, menuId: effectiveMenuId || null, taxCtx, taxRates, vatGate, location });
  }, [hallReport, hallVenueId, cart, effectiveMenuId, taxCtx, taxRates, vatGate, location]);
  const hallClearKey = hall?.clearKey || 0;
  useEffect(() => { if (hallClearKey) setCart([]); }, [hallClearKey]);

  const addToCart = (item, mods, qty, notes = '') => {
    // 5.12.125: a Combo with steps never goes in as a plain line (the set price and no food for the
    // kitchen): it goes in through addCombo, with its picks.
    if (comboHasSteps(item)) { alert(`Sorry, ${item.menu_name || item.name} cannot be ordered here.`); return; }
    // The cart line's unit price. Checkout (online and QR) charges l.price as-is,
    // so this one call is what the customer pays.
    const price = priceFor(item);
    // v5.11.81: a row with no price set is never sold for 0.00 (the till's rule, menuPricing);
    // its paid options can still price it.
    const optionsEach = (mods || []).reduce((s0, m) => s0 + (Number(m?.price) || 0) * Math.max(1, Number(m?.qty) || 1), 0);
    if (refusesNoPriceLine(item, priceType, effectiveMenuId, price + optionsEach)) { alert(`Sorry, ${item.menu_name || item.name} cannot be ordered right now.`); return; }
    // v5.11.81: a product this channel does not show is never added (lib/channelMenu.js).
    if (!channelVisible(item, visibleChannel, priceType, { comboSteps: combosReady }) || (item.parent_id && !channelVisible((items || []).find(r => r.id === item.parent_id), visibleChannel, priceType))) {
      alert(`Sorry, ${item.menu_name || item.name} cannot be ordered here.`); return;
    }
    // 5.12.115 (lib/soldAs.js): nor one that is not sold on this order type (a size follows its product).
    if (!isSoldAs(item, priceType, items)) { alert(`Sorry, ${notSoldAsWords(item, priceType, activeWord)}`); return; }
    // v5.5.128: snapshot category info on the cart line so production
    // routing on the operator side can bucket the item to the right
    // kitchen station regardless of whether the master device's local
    // menu cache has the row. cat / cats / parentId / kitchenName are
    // exactly the fields routeKioskOrderPrints.centresForItem reads.
    setCart(c => [...c, {
      uid: `${item.id}-${Date.now()}-${Math.random().toString(36).slice(2,5)}`,
      itemId: item.id,
      name: item.menu_name || item.name,
      // 2 Oct 2026 (Peter, Leeds: "it's not showing the product, just the size"): the raw
      // kitchen_name column defaults to the row's own name, and a size row is called "Big Boy",
      // so the kitchen saw "Big Boy" for "Mont Blanc — Big Boy". Only a kitchen name the venue
      // really typed rides on the line (null otherwise), the same rule as the till and the kiosk.
      kitchenName: kitchenOverride(item),
      // Triple-naming: explicit receipt name (null when not set) — the
      // checkout stamps it onto order_queue/closed_checks items so printed +
      // emailed receipts read receiptName || name.
      receiptName: receiptOverride(item),
      // Round 1 fix (19 Oct 2026): a size counts under its product's categories, "Also in" list
      // included, as on the till, the kiosk and the server's deal check (lib/lineCategories.js).
      // It read the size row's own, so an automatic deal could differ here from the till.
      ...lineCategories(item, items),
      parentId: item.parent_id || item.parentId || null,
      // v5.5.154: snapshot tax info so the cart + checkout VAT breakdown
      // works without re-fetching menu_items for each line.
      // 19 Oct 2026 (v5.11.78, channel parity): through the till's own size rule
      // (lib/taxRefs.js): a size with no VAT of its own follows its product, as on the till,
      // kiosk and QR close. This page used to read the size row alone, so a size on "Use
      // default" under a 5% product was charged the venue's 20% here and on QR pay now
      // (which reads these lines). The profile stays the row's own (cascade step 1).
      ...lineTaxRefsFor(item, items),
      price, qty, mods, notes: notes || '',
      // v5.11.81: the menu this line was priced on. The line keeps its price when a timed menu
      // flips (the till's rule), and the server values it on this menu (migration 20261020a).
      menuId: effectiveMenuId || null,
    }]);
    setOpenItem(null);
  };
  // 5.12.125: Remove on any line of a Combo takes the whole Combo (lib/online/comboCart.js).
  const removeFromCart = (uid) => setCart(c => removeBasketLine(c, uid));
  // 5.12.125: a finished Combo goes in as its own line (the set price, never to the kitchen) and one
  // line per pick (lib/online/comboCart.js comboCartLines); changing one swaps its lines in place.
  const addCombo = (item, picks) => {
    if (!combosReady || !channelVisible(item, visibleChannel, priceType, { comboSteps: true })) { alert(`Sorry, ${item.menu_name || item.name} cannot be ordered here.`); return; }
    if (!isSoldAs(item, priceType, items)) { alert(`Sorry, ${notSoldAsWords(item, priceType, activeWord)}`); return; }
    if (refusesNoPriceLine(item, priceType, effectiveMenuId, priceFor(item))) { alert(`Sorry, ${item.menu_name || item.name} cannot be ordered right now.`); return; }
    const editing = comboEdit && cart.some(l => l.comboId === comboEdit) ? comboEdit : null;
    // Its own 86 and daily count, less the ones already in the basket (review of 27 Nov 2026).
    const held = cart.filter(l => l.itemId === item.id && l.comboId !== editing).reduce((s, l) => s + (l.qty || 1), 0);
    const own = stockLevels[item.id];
    if (isItemEightySixed(item, eightySixIds) || (own && typeof own.remaining === 'number' && own.remaining - held < 1)) { alert(`Sorry, ${item.menu_name || item.name} is sold out.`); return; }
    const lines = comboCartLines({ item, picks, rows: items, priceFor, comboId: editing || newComboId(), menuId: effectiveMenuId || null });
    setCart(c => (editing ? replaceComboLines(c, editing, lines) : [...c, ...lines]));
    setComboEdit(null);
    setOpenItem(null);
  };
  const updateQty = (uid, qty) => setCart(c => c.map(l => l.uid === uid ? { ...l, qty: Math.max(1, qty) } : l));

  // 5.12.330 FOOD HALL: the hall's order screen changes this kitchen's basket (take a line out,
  // change how many) and the hall search opens one of its dishes. The page calls in through one
  // function it is given; the newest basket functions are kept in a ref so it never calls a stale one.
  const hallEdit = useRef(null);
  useEffect(() => {
    hallEdit.current = {
      remove: removeFromCart,
      setQty: updateQty,
      open: (id) => {
        const it = (items || []).find((i) => i.id === id);
        if (it && !isItemEightySixed(it, eightySixIds)) setOpenItem(it);
      },
    };
  });
  const hallBind = hall?.bind;
  useEffect(() => {
    if (!hallBind || !hallVenueId) return undefined;
    return hallBind(hallVenueId, (op, ...args) => hallEdit.current?.[op]?.(...args));
  }, [hallBind, hallVenueId]);
  // A pop-up of this kitchen is open (a dish, allergies, rewards): the hall hides its own bars so
  // they never sit over the pop-up's buttons.
  const hallCover = hall?.cover;
  const popUp = !!(openItem || showCart || showCheckout || showLoyalty || showAllergyPicker || sheet);
  useEffect(() => {
    if (!hallCover || !hallVenueId) return undefined;
    hallCover(hallVenueId, popUp);
    return () => hallCover(hallVenueId, false);
  }, [hallCover, hallVenueId, popUp]);
  // The dishes this kitchen shows (the same rows its own menu and search show), for the hall search.
  const hallRowsReport = hall?.rows;
  const hallRowsSent = useRef('');
  useEffect(() => {
    if (!hallRowsReport || !hallVenueId || loading) return;   // not before the menu has loaded
    const seen = new Set();
    const out = [];
    for (const c of topCategories) {
      for (const r of itemsForCat(c.id)) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        const kids = childrenByParent[r.id] || [];
        const prices = kids.length ? kids.map((k) => Number(priceFor(k)) || 0).filter((n) => n > 0) : [];
        out.push({
          id: r.id, name: tItemName(r) || r.name || '', description: tItemDescription(r) || '',
          price: prices.length ? Math.min(...prices) : (Number(priceFor(r)) || 0), from: prices.length > 1,
          soldOut: isItemEightySixed(r, eightySixIds),
        });
      }
    }
    const sig = JSON.stringify(out);
    if (sig === hallRowsSent.current) return;
    hallRowsSent.current = sig;
    hallRowsReport(hallVenueId, out);
  });

  const muted    = theme.isLight ? '#6b6b70' : '#a0a0a8';
  const cardBg   = theme.isLight ? '#fafafa' : '#16161a';
  const cardBdr  = theme.isLight ? '#ececef' : '#2a2a30';
  // The sticky bars were hardcoded white or near-black whatever the venue chose,
  // so a themed storefront showed a white slab between the hero and the menu.
  // Follow the real background instead (v5.7.80).
  // v5.7.99: the prep time shown on the header follows the kitchen. A venue that
  // is 20 orders deep should say so before the customer builds a basket, not
  // surprise them at checkout.
  const [busyLive, setBusyLive] = useState(null);
  useEffect(() => {
    let alive = true;
    // `.load` not `.live`: orders already made and waiting on the pass are on
    // the Orders Hub but are not kitchen work, so they must not add time here.
    const read = () => liveOrderCount(supabase, opsLocationId).then((n) => { if (alive) setBusyLive(n?.load ?? null); });
    read();
    const t = setInterval(read, 60_000);
    return () => { alive = false; clearInterval(t); };
  }, [opsLocationId]);
  // Same fallback as the checkout (lib/online/orderTiming.js leadMinutesFor, 5.12.34: one rule).
  // `|| 0` treated a venue with no column set as "no wait" and hid the pill, while the checkout
  // quoted 30 and pushed every slot 30 minutes out. One setting, two different promises.
  const prep = useMemo(() => prepMinutes(leadMinutesFor(location), busyLive ?? 0, prepRuleFromLocation(location)), [location, busyLive]);
  // The QR table pill keeps its wait words. Online no longer shows a prep pill: the header block's
  // timing row carries the range (5.12.34).
  const prepBanner = useMemo(() => {
    if (leadMinutesFor(location) <= 0) return null;
    const noun = isQr ? 'wait' : 'prep time';
    return prep.busy ? `${prep.minutes} min ${noun} · busy` : `${prep.minutes} min ${noun}`;
  }, [location, prep, isQr]);

  // 5.12.34: the slot list for the Order timing sheet, the checkout's own rule
  // (lib/online/collectionSlots.js), rebuilt on the minute tick so it never goes stale.
  const orderAheadOnly = !!closedInfo;
  const slots = useMemo(
    () => (isQr ? [] : buildCollectionSlots(location, tzOnline, prep.minutes, advanceDaysFor(location))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [isQr, location, tzOnline, prep.minutes, menuTick],
  );
  useEffect(() => {
    if (isQr) return;
    const next = settleTiming(timing, slots, { orderAheadOnly });
    if (next !== timing) setTiming({ mode: next.mode, slot: next.slot });
  }, [isQr, timing, slots, orderAheadOnly]);

  // The header block's words (lib/online/orderTiming.js, lib/online/siblingVenues.js).
  const venueAddress = venueAddressLine(location, opsVenueRow);
  const pillOpens = !isQr && !isCounter && allOrderTypes.length > 1;
  const pillWords = orderTypePillWords(orderType, { types: allOrderTypes, counterLabel: counterName, location });
  const deliveryAddress = deliveryAddressLine(delivery.address1, delivery.postcode);
  const locationParts = locationRowParts({ orderType, address: venueAddress, deliveryAddress, location });
  // 5.12.35: Delivery opens the address sheet first; the type changes on its Continue. Any other
  // type is picked at once. Used by the welcome screen and the order type sheet alike.
  const pickType = (t) => {
    if (!t) return;
    if (t === 'delivery') { setSheet('address'); return; }
    if (t !== orderType) setOrderType(t);
  };
  const fmtMinor = (m) => moneyMinor(m, delivery.quote?.currency || location?.currency);
  const minimumWords = orderType === 'delivery' ? basketMinimumWords(delivery.quote, Math.round(cartTotal * 100), fmtMinor) : '';
  const checkDeliveryAddress = (d) => quoteDeliveryAddress({ opsLocationId, delivery: d, orderSubtotalMinor: Math.round(cartTotal * 100) });
  const timingWords = timingRowWords(timing, { minutes: prep.minutes, busy: prep.busy, orderAheadOnly, delivery: orderType === 'delivery' });
  const goToVenue = (v) => {
    const url = siblingVenueUrl(v?.online_slug, typeof window !== 'undefined' ? window.location : null, customerUrl);
    if (url && typeof window !== 'undefined') window.location.assign(url);
  };
  // The address and Change location sheets render on the welcome screen too (Delivery is picked
  // there), so they live in one place for both branches.
  const deliverySheets = !isQr && (
    <>
      {sheet === 'address' && !isQr && (
        <DeliveryAddressSheet theme={theme} cardBdr={cardBdr} muted={muted} inputBg={cardBg} narrow={narrow}
          location={location} siblings={siblings} value={delivery} fmt={fmtMinor} check={checkDeliveryAddress}
          onContinue={(d) => { setDelivery(d); setSheet(null); if (orderType !== 'delivery') setOrderType('delivery'); }}
          onCollect={() => { setSheet(null); if (orderType !== 'collection') setOrderType('collection'); }}
          onTryVenue={() => setSheet('location')}
          onClose={() => setSheet(null)} />
      )}
      {sheet === 'location' && !isQr && (
        <ChangeLocationSheet theme={theme} cardBdr={cardBdr} muted={muted} narrow={narrow}
          current={{ name: venueDisplayName(location), address: venueAddress }} venues={siblings} cartCount={cartCount}
          onContinue={goToVenue}
          onClose={() => setSheet(null)} />
      )}
    </>
  );
  const query = normaliseQuery(search);

  const headerBg = vars ? 'var(--bg)' : theme.bg;

  // v5.5.147: QR confirm-table gate. Per-location qr_table_mode controls
  // whether the customer is forced through this screen:
  //   'fixed'   — skip entirely; QR scan locks the table
  //   'confirm' — show "You're at Table T5? Yes / Change" once
  //   'free'    — no table id in URL; customer types one before menu
  // State: tableConfirmed=true once the gate is passed; the chosen
  // tableLabel becomes the working table for the rest of the flow.
  const qrTableMode = location.qr_table_mode || 'confirm';
  const needsConfirm = isQr && (qrTableMode === 'confirm' || qrTableMode === 'free' || !tableId);
  const [tableConfirmed, setTableConfirmed] = useState(!needsConfirm);
  const [confirmedTable, setConfirmedTable] = useState(tableLabel || tableId || '');
  const effectiveTableLabel = tableConfirmed ? (confirmedTable || tableLabel || tableId) : null;

  // v5.5.716: adopt an existing open tab on THIS device — used by the opener (silent) and by another
  // phone after it passes the join-code gate. Mirrors the resume wiring + stashes the tab so this
  // device can keep adding silently afterwards.
  const enterTab = (tab) => {
    setPickedTableTab(tab);
    setResumeTab({
      payment_intent_id: tab.payment_intent_id, processor: 'adyen',
      tab_ref: tab.tab_ref, table_label: tab.table_label, pre_auth_amount: tab.pre_auth_amount,
      tab_join_code: tab.tab_join_code || null,
    });
    setResumeRounds(tab.rounds || []);
    setResumeChecked(true); setTableConfirmed(true); setJoined(true);
    try {
      stashTab(location.online_slug, tableId, {
        tab_ref: tab.tab_ref, payment_intent_id: tab.payment_intent_id, tab_join_code: tab.tab_join_code || null,
        processor: 'adyen',
        table_label: tab.table_label, pre_auth_amount: tab.pre_auth_amount, joined: true,
      });
    } catch { /* best effort */ }
  };

  if (isQr && !tableConfirmed) {
    return (
      <ScrollShell theme={theme} vars={vars} top={hallTop}>
        <ConfirmTableScreen
          theme={theme} cardBdr={theme.isLight ? '#ececef' : '#2a2a30'} muted={theme.isLight ? '#6b6b70' : '#a0a0a8'}
          locationName={venueDisplayName(location)}
          presetLabel={tableLabel || tableId || ''}
          mode={qrTableMode}
          openTabs={tableTabs}
          onSettleTab={async (tab) => {
            // v5.5.716: only the OPENER (device holds the matching stash) settles silently. Any other
            // phone must pass the join-code gate first — route it there by confirming the table; the
            // gate (below) then requires the code before showing the tab.
            // Database fence stage 1 (contract C6): the list carries handles, not payment ids, so
            // the opener is matched on tab_ref and the tab is read with the stashed payment id.
            const stashed = getStashedTab(location.online_slug, tableId);
            if (!tab.tab_handle && stashed?.payment_intent_id && stashed.payment_intent_id === tab.payment_intent_id) {
              enterTab(tab);   // FENCE STAGE 1 FALLBACK: the old list carried the payment id
            } else if (tab.tab_handle && stashed?.payment_intent_id && stashed.tab_ref && stashed.tab_ref === tab.tab_ref) {
              const { data } = await supabase.rpc('qr_tab_rounds', { p_location_id: String(opsLocationId), p_payment_intent_id: String(stashed.payment_intent_id) });
              if (data?.tab) enterTab({ ...mergeResumeTab(stashed, data.tab), rounds: data.rounds || [] });
              else { setPickedTableTab(tab); setTableConfirmed(true); }
            } else {
              setPickedTableTab(tab);
              setTableConfirmed(true);
            }
          }}
          onConfirm={(label) => { setConfirmedTable(label); setTableConfirmed(true); }}/>
      </ScrollShell>
    );
  }

  // v5.5.716: join-code gate. An open tab exists on this table and this device is NEITHER the opener
  // (no matching stash → resumeTab stays null) NOR already joined this session → it must enter the
  // table code before it can add to or settle the tab. Closes the hole where any scanner of the printed
  // QR could pile onto / close someone else's tab.
  const openTabAtTable = pickedTableTab || tableTabs[0] || null;
  if (isQr && resumeChecked && tableConfirmed && openTabAtTable && !resumeTab && !joined) {
    return (
      <ScrollShell theme={theme} vars={vars} top={hallTop}>
        <JoinTabScreen
          theme={theme}
          tableLabel={effectiveTableLabel}
          hasCode={openTabAtTable.tab_handle ? openTabAtTable.has_join_code === true : !!openTabAtTable.tab_join_code}
          onJoin={async (code) => {
            // Database fence stage 1 (contract C6, gap G5): the code is checked on the server
            // (qr_tab_join, 8 wrong tries per tab per hour), never against a code in this page.
            if (openTabAtTable.tab_handle) {
              // Fix round (C16): a session FIRST, so the server remembers this phone as a member
              // of the tab and its later rounds need no code.
              await ensureCustomerSession();
              const { data, error } = await supabase.rpc('qr_tab_join', {
                p_location_id: String(opsLocationId), p_tab_handle: String(openTabAtTable.tab_handle), p_join_code: String(code),
              });
              if (!error && data?.ok && data.tab) {
                enterTab({ ...data.tab, rounds: data.rounds || [] });
                return true;
              }
              return {
                ok: false,
                message: data?.reason === 'locked' || data?.reason === 'tab_not_yours'
                  ? publicOrderRefusalMessage(data, null)
                  : (data?.message || null),
                locked: data?.reason === 'locked' || data?.reason === 'staff_only',
              };
            }
            // FENCE STAGE 1 FALLBACK: the old list carried the code (only while qr_table_open_tabs does not exist).
            if (openTabAtTable.tab_join_code && String(code) === String(openTabAtTable.tab_join_code)) {
              enterTab(openTabAtTable);
              return true;
            }
            return false;
          }}/>
      </ScrollShell>
    );
  }

  // v5.5.155: QR tab-resume gate. Renders before the menu / cart so a
  // returning customer's tab is the FIRST thing they see. existingTab is
  // null until they tap Add more — until then the resume screen is the
  // only thing on screen. After Add more, the menu loads and a small
  // "Adding to Table 4.1 · £23.50 so far" badge surfaces in the header
  // (built next).
  // 5.12.345: the venue is closed to QR orders, but this phone has an open tab. It may settle the
  // tab (Close & pay); it may not add to it. With no open tab after the check, the closed page shows.
  if (settleOnly && !resumeChecked) return null;
  if (settleOnly && !resumeTab && !trackerRef) return settleOnly;   // after Close & pay, the receipt shows
  if (isQr && resumeChecked && resumeTab && !existingTab) {
    const runningTotal = (resumeRounds || []).reduce((s, r) => s + Number(r.total || 0), 0);
    return (
      <ScrollShell theme={theme} vars={vars} top={hallTop}>
        <TabResumeScreen
          slug={location.online_slug}
          tableId={tableId}
          tableLabel={effectiveTableLabel}
          tab={resumeTab}
          rounds={resumeRounds}
          runningTotal={runningTotal}
          theme={theme}
          /* 28 Sep 2026: the venue rows this page already loaded, so the tab's close books its VAT */
          taxCtx={taxCtx}
          menuItems={items}
          taxRates={taxRates}
          vatGate={vatGate} /* 8 Oct 2026: no close (no capture) while the rates are not loaded */
          onRetryRates={retryRates}
          onAddMore={settleOnly ? null : () => setExistingTab({ ...resumeTab, runningTotal, rounds: resumeRounds })}
          onClosed={() => {
            setResumeTab(null); setResumeRounds([]); setExistingTab(null);
            setTrackKey(chooseTrackKey({ paymentIntentId: resumeTab.payment_intent_id }));   // fence stage 1 (C3)
            setTrackerRef(resumeTab.tab_ref); // jump to live tracker
          }}
          onAbandon={() => {
            clearStashedTab(location.online_slug, tableId);
            setResumeTab(null); setResumeRounds([]);
          }}/>
      </ScrollShell>
    );
  }

  // If we're tracking a paid order, that's the only thing on screen.
  if (trackerRef) {
    return (
      <>
        {justOpenedCode && (
          <div style={{ position: 'fixed', top: 0, left: 0, right: 0, zIndex: 50, background: theme.accent, color: '#fff', padding: '12px 16px', textAlign: 'center', fontSize: 13.5, fontWeight: 700, lineHeight: 1.5 }}>
            Tab open · Table code <span style={{ fontFamily: 'var(--font-mono, monospace)', letterSpacing: '0.15em', fontSize: 16 }}>{justOpenedCode}</span> — share it so others at your table can add to this tab
            <button onClick={() => setJustOpenedCode(null)} style={{ marginLeft: 10, background: 'rgba(255,255,255,.25)', border: 'none', borderRadius: 7, color: '#fff', padding: '3px 10px', cursor: 'pointer', fontWeight: 700 }}>Got it</button>
          </div>
        )}
        {unverifiedNotice && (
          <div style={{ position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 50, background: '#b45309', color: '#fff', padding: '12px 16px', textAlign: 'center', fontSize: 13.5, fontWeight: 700, lineHeight: 1.5 }}>
            {unverifiedNotice}
            <button onClick={() => setUnverifiedNotice(null)} style={{ marginLeft: 10, background: 'rgba(255,255,255,.25)', border: 'none', borderRadius: 7, color: '#fff', padding: '3px 10px', cursor: 'pointer', fontWeight: 700 }}>OK</button>
          </div>
        )}
        <OrderTracker tz={location?.timezone || 'Europe/London'} orderRef={trackerRef} locationId={opsLocationId} theme={theme}
          counter={isCounter}
          trackKey={trackKey}
          onClose={() => { setTrackerRef(null); setTrackKey(null); setUnverifiedNotice(null); if (!isQr && !isCounter) setOrderType(null); }}/>
      </>
    );
  }

  // Welcome step — first thing customers see
  if (!orderType) {
    return (
      <ScrollShell theme={theme} vars={vars} top={hallTop} notice={closedNotice}>
        {paymentNotice === 'cancel' && (
          <div style={{
            position: 'fixed', top: 16, left: '50%', transform: 'translateX(-50%)', zIndex: 70,
            padding: '12px 18px', borderRadius: 12, background: '#fef3c7',
            border: '1px solid #f59e0b', color: '#78350f', fontSize: 13, fontWeight: 700,
            boxShadow: '0 8px 24px rgba(0,0,0,0.15)',
          }}>{venueText('Payment [[cancelled]]', location)} — your order wasn't placed.</div>
        )}
        {paymentNotice === 'verify_failed' && (
          <div style={{
            position: 'fixed', top: 16, left: '50%', transform: 'translateX(-50%)', zIndex: 70,
            padding: '12px 18px', borderRadius: 12, background: '#fee2e2',
            border: '1px solid #ef4444', color: '#7f1d1d', fontSize: 13, fontWeight: 700,
            boxShadow: '0 8px 24px rgba(0,0,0,0.15)',
          }}>Couldn't confirm payment. If you were charged, contact the venue with your order ref.</div>
        )}
        <Welcome
          theme={theme}
          orderTypes={allOrderTypes}
          loyalty={loyalty}
          onPickType={pickType}
          onLoyalty={() => setShowLoyalty(true)}/>
        {deliverySheets}
        {showLoyalty && (
          <LoyaltyModal theme={theme} cardBdr={cardBdr} muted={muted}
            companyId={location.company_id}
            locationId={location.ops_location_id || location.id}
            onClose={() => setShowLoyalty(false)}
            onVerified={(phone, data) => { setLoyalty({ phone, verified: true, ...data }); setShowLoyalty(false); }}/>
        )}
      </ScrollShell>
    );
  }

  return (
    <ScrollShell theme={theme} vars={vars} top={hallTop} extraBottomPad={cart.length > 0 || hall ? 96 : 0} notice={closedNotice}>
      {/* Themeable header (cinematic / framed / compact) */}
      <MenuHeader theme={mt} name={venueDisplayName(location)} pills={
        isQr
          // v5.8.6: a QR diner had no wait signal anywhere in the journey. The
          // pill that used to show it was left behind in a dead component.
          ? [{ label: `Table ${effectiveTableLabel}` }].concat(prepBanner ? [{ label: prepBanner }] : [])
          : (mt.showOpenStatus
            ? (closedInfo
              ? [{ label: reopenShort ? `Closed — opens ${reopenShort}` : 'Closed' }]
              : [{ label: 'Open now', dot: true, green: true }])   // 5.12.34: the prep time moved to the header block's timing row
            : [])
      }/>

      {/* 5.12.330 FOOD HALL: the hall chooses table or collect for every kitchen, so a kitchen in a
          hall shows only how long it takes, never its own order type, address or venue switch. */}
      {hall && !browseOnly && timingWords && (
        <div style={{ padding: '12px 18px 4px', fontSize: 15, color: muted, maxWidth: 1100, margin: '0 auto' }}>{timingWords}</div>
      )}
      {/* 5.12.34: the ordering header block (Toast's layout on our theme). Not on a QR table. */}
      {!isQr && !hall && (
        <OnlineHeaderBlock
          theme={theme} muted={muted} narrow={narrow}
          name={venueDisplayName(location)} address={venueAddress}
          canChangeLocation={siblings.length > 0} onChangeLocation={() => setSheet('location')}
          pillIcon={<EmojiIcon value={orderTypeChip(orderType, { counterLabel: counterName }).icon} size={16} />} pillLabel={pillWords}
          pillOpens={pillOpens} onPill={() => setSheet('type')}
          locationWords={locationParts.lead} locationBold={locationParts.bold}
          locationOpens={orderType === 'delivery' || siblings.length > 0} onLocationRow={() => setSheet(orderType === 'delivery' ? 'address' : 'location')}
          timingWords={timingWords} timingDashed={timing.mode !== 'scheduled'}
          timingOpens={!isCounter && !browseOnly} onTimingRow={() => setSheet('timing')}
        />
      )}

      {/* Sticky header — order-type pill + allergy filter + loyalty + categories */}
      <div style={{
        position: 'sticky', top: noticeH, zIndex: 8,
        background: headerBg, backdropFilter: 'saturate(180%) blur(12px)',
        WebkitBackdropFilter: 'saturate(180%) blur(12px)',
        borderBottom: `1px solid ${cardBdr}`,
      }}>
        {/* v5.5.749: the venue logo, name, and table live in the header ABOVE.
            The sticky bar carries only ACTIONS + categories so nothing is doubled
            up (matches the customer-facing design). Sign-in sits left, Allergies right. */}
        <div style={{ maxWidth: 1100, margin: '0 auto', padding: '12px 20px 0',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {/* 5.12.34: the order type pill moved to the header block above (it opens a sheet to
                pick in place; it no longer sends the customer back to the welcome screen). */}

            {/* Loyalty / sign-in */}
            <button onClick={() => { if (!loyalty?.verified) setShowLoyalty(true); }} className="op-btn" style={{
              padding: '6px 12px', borderRadius: 99,
              background: loyalty?.verified ? `${theme.accent}18` : 'transparent',
              color: loyalty?.verified ? theme.accent : theme.fg,
              border: `1px solid ${loyalty?.verified ? theme.accent + '44' : cardBdr}`,
              fontSize: 12, fontWeight: 700, fontFamily: 'inherit', cursor: loyalty?.verified ? 'default' : 'pointer',
            }}>
              {loyalty?.verified
                ? `✦ ${loyalty.customer?.name?.split(' ')[0] || loyalty.phone}${loyalty.loyalty?.points_balance ? ` · ${loyalty.loyalty.points_balance} pts` : ''}`
                : '✦ Sign in for rewards'}
            </button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {/* v5.11.81: menu language (only when the venue has the guest's language) */}
          {menuLangOffer && (
            <button onClick={() => setMenuLang(menuLang === 'en' ? menuLangOffer.lang : 'en')} className="op-btn" style={{
              padding: '6px 12px', borderRadius: 99, background: 'transparent', color: theme.fg,
              border: `1px solid ${cardBdr}`, fontSize: 12, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer',
            }}>{languageLabel(menuLang === 'en' ? menuLangOffer.lang : 'en')}</button>
          )}
          {/* Allergy filter — only shown when there are allergens to filter */}
          {knownAllergens.length > 0 && (
            <button onClick={() => setShowAllergyPicker(true)} className="op-btn" style={{
              padding: '6px 12px', borderRadius: 99,
              background: activeAllergens.length ? '#ef444420' : 'transparent',
              color: activeAllergens.length ? '#ef4444' : theme.fg,
              border: `1px solid ${activeAllergens.length ? '#ef4444' : cardBdr}`,
              fontSize: 12, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer',
              display: 'inline-flex', alignItems: 'center', gap: 6,
            }}>
              <Icon name="warn" size={14} />
              <span>{activeAllergens.length ? `${activeAllergens.length} allergy filter${activeAllergens.length === 1 ? '' : 's'}` : 'Allergies'}</span>
            </button>
          )}
          </div>
        </div>

        {/* Category chips, with the menu search at the right end (5.12.34). On a phone the search is
            an icon that expands over the chips. */}
        <div style={{ maxWidth: 1100, margin: '0 auto', padding: '6px 20px 10px', display: 'flex', alignItems: 'center', gap: 10 }}>
          {!(narrow && searchOpen) && (
            <div style={{ flex: 1, minWidth: 0,
              overflowX: 'auto', whiteSpace: 'nowrap',
              WebkitOverflowScrolling: 'touch',
              scrollbarWidth: 'none', msOverflowStyle: 'none',
            }}>
              {topCategories.map(c => {
                if (itemsForCat(c.id).length === 0) return null;
                const jump = () => document.getElementById(`cat-${c.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                return (
                  <button key={c.id} className="op-btn" onClick={() => {
                    // A chip tap while searching clears the search first, so the section is there to scroll to.
                    if (query) { setSearch(''); setTimeout(jump, 0); } else jump();
                  }} style={{
                    display: 'inline-block', padding: '7px 13px', marginRight: 6,
                    borderRadius: 99,
                    background: 'transparent', color: theme.fg,
                    border: `1.5px solid ${cardBdr}`,
                    fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
                  }}>{tCategoryLabel(c) || c.name}</button>
                );
              })}
            </div>
          )}
          {narrow && !searchOpen ? (
            <button type="button" aria-label="Search the menu" className="op-btn" onClick={() => setSearchOpen(true)} style={{
              flex: 'none', width: 38, height: 38, borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
              background: query ? `${theme.accent}18` : 'transparent', color: theme.fg, border: `1.5px solid ${query ? theme.accent : cardBdr}`, cursor: 'pointer',
            }}><SearchIcon /></button>
          ) : (
            <div style={{ flex: narrow ? 1 : '0 0 240px', minWidth: 0, position: 'relative', display: 'flex', alignItems: 'center' }}>
              <span aria-hidden="true" style={{ position: 'absolute', left: 13, display: 'inline-flex', color: muted, pointerEvents: 'none' }}><SearchIcon size={16} /></span>
              {/* type text, not search: WebKit draws its own clear cross inside a search input next to ours */}
              <input type="text" role="searchbox" inputMode="search" value={search} onChange={e => setSearch(e.target.value)} placeholder="Search" aria-label="Search the menu"
                autoFocus={narrow && searchOpen} enterKeyHint="search" autoComplete="off"
                style={{
                  width: '100%', padding: '9px 36px 9px 38px', borderRadius: 999, boxSizing: 'border-box',
                  border: `1.5px solid ${query ? theme.accent : cardBdr}`, background: 'transparent', color: theme.fg,
                  fontSize: 14, fontWeight: 600, fontFamily: 'inherit', outline: 'none', WebkitAppearance: 'none',
                }} />
              {(query || (narrow && searchOpen)) && (
                <button type="button" aria-label="Clear search" onClick={() => { setSearch(''); setSearchOpen(false); }} style={{
                  position: 'absolute', right: 6, width: 28, height: 28, borderRadius: '50%', border: 'none', background: 'transparent',
                  color: theme.fg, fontSize: 18, lineHeight: 1, cursor: 'pointer', fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                }}>×</button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Allergy banner — visible across pages while a filter is active */}
      {activeAllergens.length > 0 && (
        <div style={{
          maxWidth: 1100, margin: '0 auto', padding: '12px 20px 0',
        }}>
          <div style={{
            padding: '10px 14px', borderRadius: 10,
            background: '#ef444415', border: '1px solid #ef444455',
            fontSize: 12, color: '#b91c1c', fontWeight: 600, lineHeight: 1.5,
          }}>
            <Icon name="warn" size={14} style={{ display: 'inline-block', verticalAlign: '-0.15em', marginRight: 6 }} />Items containing <b>{activeAllergens.join(', ')}</b> are marked on the menu. Always confirm with the venue if you have a severe allergy.
          </div>
        </div>
      )}

      {/* v5.11.93 (multi site stock Drop 2): the 2,000 kcal line once, where the venue shows calories. */}
      {showKcal && (
        <div style={{ maxWidth: 1100, margin: '0 auto', padding: '12px 20px 0', fontSize: 12, color: '#64748b', fontWeight: 600 }}>{kcalNote(null, location?.currency || undefined) /* 5.12.57: FDA line at a US venue */}</div>
      )}

      {/* MENU body */}
      <div style={{ maxWidth: 1100, margin: '0 auto', padding: '24px 20px 40px' }}>
        {loading && <div style={{ padding: 80, textAlign: 'center', color: muted }}>Loading menu…</div>}

        {!loading && items.length === 0 && (
          <div style={{ padding: 60, textAlign: 'center', color: muted }}>
            <div style={{ marginBottom: 8, display: 'flex', justifyContent: 'center' }}><Icon name="clipboard" size={32} /></div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>Menu is empty right now.</div>
            <div style={{ fontSize: 12, marginTop: 4 }}>Check back later or contact the venue directly.</div>
          </div>
        )}

        {!loading && items.length > 0 && (() => {
          const cardFor = (item) => {
            // v5.5.141: variant parent is sold-out only when ALL of its
            // children are 86'd. Single-variant 86 still leaves the
            // parent tappable so the customer can pick a sibling size.
            const vinfo = variantInfo(item);
            const itemSoldOut = isItemEightySixed(item, eightySixIds);
            const variantsAllSoldOut = vinfo?.kids?.length
              ? vinfo.kids.every(k => isItemEightySixed(k, eightySixIds))
              : false;
            const is86 = itemSoldOut || variantsAllSoldOut;
            const stock = stockLevels[item.id] || null;
            return (
              <ItemCard key={item.id} item={item} theme={theme} priceFor={priceFor} defaultImage={defaultImage}
                cardBg={cardBg} cardBdr={cardBdr} muted={muted}
                variantInfo={vinfo}
                unsafe={unsafeFor(item, childrenByParent[item.id])}
                is86={is86}
                stock={stock}
                onPick={() => is86 ? null : setOpenItem(item)}/>
            );
          };
          const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(47%, 300px), 1fr))', gap: 14 };
          const heading = (label, count) => (
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 18 }}>
              <h2 style={{ fontFamily: DISPLAY_FONT, fontWeight: 700, fontSize: 'clamp(20px,4.4cqw,28px)', margin: 0, letterSpacing: '-.02em', color: 'var(--ink)' }}>{label}</h2>
              <span style={{ height: 1, flex: 1, background: 'var(--line)' }} />
              <span style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 600 }}>{count}</span>
            </div>
          );
          // 5.12.34: search. The SAME rows the sections show (itemsForCat: sold alone, visible on
          // this channel, on the menu), matched on the name and description in the menu language
          // (lib/online/menuSearch.js), as one Results section in place of the categories.
          if (query) {
            // Each row carries the label(s) of the section(s) it shows under, so "pizza" finds the pizzas.
            const sectionsOf = new Map();
            const rows = topCategories.flatMap(c => itemsForCat(c.id).map(r => {
              const label = tCategoryLabel(c) || c.name || '';
              sectionsOf.set(r.id, [...(sectionsOf.get(r.id) || []), label]);
              return r;
            }));
            const results = searchMenuRows(rows, query, { name: tItemName, description: tItemDescription, section: (r) => sectionsOf.get(r.id) || [] });
            return (
              <section id="search-results" aria-live="polite" style={{ marginBottom: 36, scrollMarginTop: 80 + noticeH }}>
                {heading('Results', searchCountWords(results.length, query))}
                {results.length
                  ? <div style={grid}>{results.map(cardFor)}</div>
                  : <div style={{ padding: '28px 0', color: muted, fontSize: 14, fontWeight: 600 }}>Nothing on the menu matches. Try another word, or clear the search to see every section.</div>}
              </section>
            );
          }
          return topCategories.map(cat => {
            const catItems = itemsForCat(cat.id);
            if (!catItems.length) return null;
            return (
              <section key={cat.id} id={`cat-${cat.id}`} style={{ marginBottom: 36, scrollMarginTop: 80 + noticeH }}>
                {heading(<>{tCategoryLabel(cat) || cat.name}</>, `${catItems.length} item${catItems.length === 1 ? '' : 's'}`)}
                <div style={grid}>{catItems.map(cardFor)}</div>
              </section>
            );
          });
        })()}
      </div>

      {/* Floating cart CTA. In a food hall the hall shows one bar for every kitchen (5.12.330). */}
      {cart.length > 0 && !hall && (
        <div style={{
          position: 'fixed', bottom: 0, left: 0, right: 0, zIndex: 20,
          padding: '14px 16px calc(14px + env(safe-area-inset-bottom)) 16px',
          background: headerBg, backdropFilter: 'saturate(180%) blur(12px)',
          WebkitBackdropFilter: 'saturate(180%) blur(12px)',
          borderTop: `1px solid ${cardBdr}`,
          display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 8,
        }}>
          {/* 5.12.35: under the delivery minimum, say how much more before checkout (lib/online/deliveryCoverage.js) */}
          {minimumWords && (
            <div role="status" style={{ width: '100%', maxWidth: 540, textAlign: 'center', fontSize: 13.5, fontWeight: 700, color: theme.fg }}>{minimumWords}</div>
          )}
          <button onClick={() => setShowCart(true)} className="op-btn-primary" style={{
            width: '100%', maxWidth: 540,
            padding: '16px 22px', borderRadius: 14,
            background: theme.accent, color: contrastFg(theme.accent),
            border: 'none', fontSize: 16, fontWeight: 800, fontFamily: 'inherit',
            cursor: 'pointer', boxShadow: '0 10px 24px rgba(0,0,0,0.15)',
            display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          }}>
            <span>{cartCount} item{cartCount === 1 ? '' : 's'} · {venueText('View [[basket]]', location)}</span>
            <span>{money(cartTotal)}</span>
          </button>
        </div>
      )}

      {openItem && combosReady && comboHasSteps(openItem) && (
        <OnlineComboSheet
          key={comboEdit || openItem.id}
          item={openItem} theme={theme} rows={items} priceFor={priceFor}
          orderType={priceType} fulfilment={priceType}
          eightySixIds={eightySixIds} stockLevels={stockLevels}
          basket={comboEdit ? cart.filter(l => l.comboId !== comboEdit) : cart}
          instGroupDefs={instGroupDefs} defaultImage={defaultImage}
          avoidAllergens={activeAllergens} showCalories={showKcal}
          initialPicks={comboEdit ? comboPicksInBasket(cart, comboEdit) : null}
          addLabel={comboEdit ? 'Save changes' : venueText('Add to [[basket]]', location)}
          noPrice={(row) => refusesNoPriceLine(row, priceType, effectiveMenuId, priceFor(row))}
          onClose={() => { setOpenItem(null); setComboEdit(null); }}
          onAdd={(picks) => addCombo(openItem, picks)}
        />
      )}
      {openItem && !(combosReady && comboHasSteps(openItem)) && (
        <OnlineItemSheet
          defaultImage={defaultImage}
          item={openItem} theme={theme} allItems={items} priceFor={priceFor}
          fulfilment={priceType}
          avoidAllergens={activeAllergens} showCalories={showKcal}
          instGroupDefs={instGroupDefs}
          eightySixIds={eightySixIds}
          stockLevels={stockLevels} cart={cart}
          onClose={() => setOpenItem(null)}
          onAdd={(item, mods, qty, notes) => addToCart(item, mods, qty, notes)}
        />
      )}

      {showCart && (
        <OnlineCart
          cart={cart} theme={theme} orderType={orderType}
          taxRates={taxRates}
          taxCtx={taxCtx} /* v5.7.34: the unified seam context - LIVE */
          checkoutDisabledReason={browseOnly
            ? `We're closed${reopenShort ? ` — ordering opens ${reopenShort}` : ' — online ordering is unavailable right now'}.`
            : null}
          onClose={() => setShowCart(false)}
          onRemove={removeFromCart} onUpdateQty={updateQty}
          onEditCombo={(comboId) => {
            // 5.12.125: the Combo opens again with its picks, and Save swaps its lines in place.
            const parent = cart.find(l => l.comboId === comboId && l.comboRole === 'parent');
            const row = parent ? (items || []).find(r => r.id === parent.itemId) : null;
            if (!row || !comboHasSteps(row)) { alert('This one cannot be changed any more. Remove it and add it again.'); return; }
            setShowCart(false); setComboEdit(comboId); setOpenItem(row);
          }}
          onCheckout={() => {
            if (browseOnly) return; // belt & braces — the cart button is disabled too
            setShowCart(false);
            if (hall) { hall.onCheckout(); return; }   // 5.12.327: the hall's one checkout
            setShowCheckout(true);
          }}
        />
      )}

      {showCheckout && !isQr && (
        <OnlineCheckout
          cart={cart} theme={theme} location={location}
          orderType={orderType} loyalty={loyalty}
          menuId={effectiveMenuId} /* fence stage 1: the menu these prices came from, so the server prices from the same one */
          menuItems={items} /* free item rewards match by name across sites (loyaltyMenuMatch.js) */
          categories={categories} /* v5.9.66: and by CATEGORY, through this site's own rows */
          taxRates={taxRates}
          taxCtx={taxCtx} /* v5.7.34: the unified seam context - LIVE */
          vatGate={vatGate} /* 8 Oct 2026: no payment while the rates are not loaded */
          onRetryRates={retryRates}
          orderAheadOnly={orderAheadOnly}
          timing={timing} onTimingChange={setTiming} /* 5.12.34: the page's timing choice, one state with the header */
          delivery={delivery} onDeliveryChange={setDelivery} /* 5.12.35: the address, coordinates and quote the sheet took, one state with the header */
          counter={isCounter}
          counterLabel={counterName}
          onClose={() => setShowCheckout(false)}
          onOpenLoyalty={() => { setShowCheckout(false); setShowLoyalty(true); }}
          onLoyaltyVerified={(ph, data) => { setLoyalty({ phone: ph, verified: true, ...data }); }}
          onPlaced={(info) => {
            setShowCheckout(false);
            setCart([]);
            setTrackKey(chooseTrackKey({ trackToken: info.trackToken, phone: info.phone }));   // fence stage 1 (C3)
            setUnverifiedNotice(info.paymentUnverified ? UNVERIFIED_MESSAGE : null);
            setTrackerRef(info.ref); // → live OrderTracker
          }}/>
      )}
      {showCheckout && isQr && (
        <QrCheckout
          cart={cart} theme={theme} location={location}
          menuId={effectiveMenuId} /* fence stage 1: the menu these prices came from */
          tableId={tableId} tableLabel={effectiveTableLabel}
          taxRates={taxRates}
          taxCtx={taxCtx} /* v5.7.34: the unified seam context - LIVE */
          vatGate={vatGate} /* 8 Oct 2026: no payment while the rates are not loaded */
          onRetryRates={retryRates}
          existingTab={existingTab}
          loyalty={loyalty}
          onClose={() => setShowCheckout(false)}
          onPlaced={(info) => {
            setShowCheckout(false);
            setCart([]);
            if (info.joinCode) setJustOpenedCode(info.joinCode);   // v5.5.716: show the opener their share code
            setTrackKey(chooseTrackKey({ trackToken: info.trackToken, paymentIntentId: info.paymentIntentId }));   // fence stage 1 (C3)
            setUnverifiedNotice(info.paymentUnverified ? UNVERIFIED_MESSAGE : null);
            setTrackerRef(info.ref);
          }}/>
      )}

      {confirmation && (
        <ConfirmationModal
          theme={theme} cardBdr={cardBdr} muted={muted}
          info={confirmation}
          onClose={() => setConfirmation(null)}/>
      )}

      {/* 5.12.34: the header block's sheets (centred on a wide screen, from the bottom on a phone) */}
      {sheet === 'type' && !isQr && (
        <OrderTypeSheet theme={theme} cardBdr={cardBdr} muted={muted} narrow={narrow}
          choices={orderTypeChoices(allOrderTypes, location)} value={orderType}
          icons={{ collection: <EmojiIcon value={orderTypeChip('collection').icon} size={20} />, delivery: <EmojiIcon value={orderTypeChip('delivery').icon} size={20} /> }}
          onPick={pickType}
          onClose={() => setSheet((s) => (s === 'type' ? null : s))} /* Delivery has just opened the address sheet: leave it */ />
      )}
      {sheet === 'timing' && !isQr && (
        <OrderTimingSheet theme={theme} cardBdr={cardBdr} muted={muted} narrow={narrow}
          timing={timing} slots={slots} orderAheadOnly={orderAheadOnly}
          asapWords={`${orderType === 'delivery' ? 'Delivered' : 'Ready'} in ${prepRangeWords(prep.minutes)}${prep.busy ? ', busy' : ''}`}
          onConfirm={(t) => setTiming(t)}
          onClose={() => setSheet(null)} />
      )}
      {deliverySheets}

      {showAllergyPicker && (
        <AllergyPickerModal
          theme={theme} cardBdr={cardBdr}
          all={knownAllergens}
          active={activeAllergens}
          onClose={() => setShowAllergyPicker(false)}
          onSave={(next) => { setActiveAllergens(next); setShowAllergyPicker(false); }}/>
      )}

      {showLoyalty && (
        <LoyaltyModal theme={theme} cardBdr={cardBdr} muted={muted}
          companyId={location.company_id}
          locationId={location.ops_location_id || location.id}
          onClose={() => setShowLoyalty(false)}
          onVerified={(phone, data) => { setLoyalty({ phone, verified: true, ...data }); setShowLoyalty(false); }}/>
      )}
    </ScrollShell>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ScrollShell — wraps the surface in its own scroll container so we don't
// inherit the operator app's body { overflow: hidden } from globals.css.
function ScrollShell({ theme, vars, extraBottomPad = 0, notice = null, top = 0, children }) {
  return (
    <div style={{
      ...(vars || {}),
      position: 'fixed', top, left: 0, right: 0, bottom: 0, overflowY: 'auto', overflowX: 'hidden',
      WebkitOverflowScrolling: 'touch', containerType: 'inline-size',
      background: vars ? 'var(--bg)' : theme.bg, color: vars ? 'var(--ink)' : theme.fg,
      fontFamily: "'Hanken Grotesk', system-ui, sans-serif",
      paddingBottom: extraBottomPad,
    }}>
      {notice}
      {children}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Welcome — first thing the customer sees. They pick collection vs delivery
// before menu loads. Loyalty entry sits below the order-type buttons.
function Welcome({ theme, orderTypes, loyalty, onPickType, onLoyalty }) {
  const heroBg = theme.hero
    ? `linear-gradient(180deg, rgba(0,0,0,0.25) 0%, rgba(0,0,0,0.65) 100%), url(${theme.hero}) center/cover no-repeat`
    : `linear-gradient(135deg, ${theme.accent}, ${shade(theme.accent, -25)})`;
  return (
    <div style={{
      minHeight: '100%', background: heroBg, color: '#fff',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      padding: '40px 20px', textAlign: 'center',
    }}>
      <div style={{ maxWidth: 480, width: '100%' }}>
        {theme.logo
          ? <img src={theme.logo} alt={theme.name} style={{
              height: 80, width: 'auto', maxWidth: 300, borderRadius: 18, objectFit: 'contain',
              background: '#fff', padding: '10px 14px', boxSizing: 'border-box',
              boxShadow: '0 8px 28px rgba(0,0,0,0.4)', margin: '0 auto 18px',
            }}/>
          : <div style={{
              width: 100, height: 100, borderRadius: 22,
              background: theme.accent, color: contrastFg(theme.accent),
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              fontSize: 44, fontWeight: 900, border: '4px solid #fff',
              boxShadow: '0 8px 28px rgba(0,0,0,0.4)', margin: '0 auto 18px',
            }}>{theme.name[0]}</div>
        }
        <div style={{ fontSize: 32, fontWeight: 900, letterSpacing: '-0.025em',
          textShadow: '0 2px 8px rgba(0,0,0,0.5)', marginBottom: 4,
        }}>{theme.name}</div>
        <div style={{ fontSize: 14, fontWeight: 600, opacity: 0.95,
          textShadow: '0 1px 4px rgba(0,0,0,0.4)', marginBottom: 32,
        }}>How would you like to order?</div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {orderTypes.map(t => (
            <button key={t.id} className="op-btn-primary" onClick={() => onPickType(t.id)} style={{
              padding: '20px 22px', borderRadius: 16,
              background: 'rgba(255,255,255,0.95)', color: '#1a1a1a',
              border: 'none', cursor: 'pointer', fontFamily: 'inherit',
              display: 'flex', alignItems: 'center', gap: 16, textAlign: 'left',
              boxShadow: '0 4px 14px rgba(0,0,0,0.18)',
              transition: 'transform .12s ease',
            }}
              onMouseEnter={e => { e.currentTarget.style.transform = 'translateY(-2px)'; }}
              onMouseLeave={e => { e.currentTarget.style.transform = ''; }}>
              <div style={{ fontSize: 28 }}><Icon name={t.icon} size={28} /></div>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 17, fontWeight: 800 }}>{t.label}</div>
                <div style={{ fontSize: 12, color: '#6b6b70', marginTop: 2 }}>{t.desc}</div>
              </div>
              <div style={{ fontSize: 22, color: '#9a9aa1' }}>→</div>
            </button>
          ))}
        </div>

        {/* Loyalty entry */}
        <button onClick={() => { if (!loyalty?.verified) onLoyalty(); }} style={{
          marginTop: 24, padding: loyalty?.verified ? '14px 24px' : '12px 20px', borderRadius: loyalty?.verified ? 16 : 99,
          background: loyalty?.verified ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.18)',
          color: loyalty?.verified ? '#1a1a1a' : '#fff',
          border: loyalty?.verified ? 'none' : '1px solid rgba(255,255,255,0.5)',
          fontSize: 13, fontWeight: 700, cursor: loyalty?.verified ? 'default' : 'pointer', fontFamily: 'inherit',
          backdropFilter: loyalty?.verified ? 'none' : 'saturate(180%) blur(8px)',
          boxShadow: loyalty?.verified ? '0 4px 14px rgba(0,0,0,0.18)' : 'none',
          textAlign: 'center',
        }}>
          {loyalty?.verified
            ? <>
                <div style={{ fontSize: 16, fontWeight: 800, marginBottom: 2 }}>
                  ✦ Welcome{loyalty.customer?.name ? `, ${loyalty.customer.name.split(' ')[0]}` : ''}!
                </div>
                <div style={{ fontSize: 12, fontWeight: 600, color: '#6b6b70' }}>
                  {loyalty.loyalty?.points_balance ? `${loyalty.loyalty.points_balance} points` : 'Earning points on this order'}
                </div>
              </>
            : '✦ Sign in for loyalty rewards'}
        </button>

        <div style={{ marginTop: 32, fontSize: 11, opacity: 0.75, textShadow: '0 1px 3px rgba(0,0,0,0.4)' }}>
          Powered by Serv OS
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Allergy picker — minimal modal that lets the customer toggle which
// allergens to filter out. Mirrors the kiosk's allergen flow.
function AllergyPickerModal({ theme, cardBdr, all, active, onClose, onSave }) {
  const [picked, setPicked] = useState(active);
  const togglePick = (a) => setPicked(p => p.includes(a) ? p.filter(x => x !== a) : [...p, a]);

  return (
    <div onClick={onClose} style={{
      position: 'fixed', inset: 0, zIndex: 40, background: 'rgba(0,0,0,0.6)',
      display: 'flex', alignItems: 'flex-end', justifyContent: 'center',
    }}>
      <div onClick={e => e.stopPropagation()} style={{
        width: '100%', maxWidth: 520, maxHeight: 'min(92vh, calc(100% - 12px))', overflowY: 'auto',
        background: theme.bg, color: theme.fg,
        borderRadius: '18px 18px 0 0',
        boxShadow: '0 -10px 40px rgba(0,0,0,0.3)',
      }}>
        <div style={{ padding: '14px 0 6px', display: 'flex', justifyContent: 'center' }}>
          <div style={{ width: 44, height: 5, borderRadius: 3, background: cardBdr }}/>
        </div>
        <div style={{ padding: '12px 22px 6px' }}>
          <div style={{ fontSize: 22, fontWeight: 800, letterSpacing: '-0.02em' }}>Allergy filter</div>
          <div style={{ fontSize: 12, opacity: 0.7, marginTop: 4, lineHeight: 1.55 }}>
            We'll mark items containing any of the allergens you pick. <b>Always confirm with the venue</b> if you have a severe allergy — accidental cross-contamination is possible.
          </div>
        </div>
        <div style={{ padding: '12px 22px 0', display: 'flex', flexWrap: 'wrap', gap: 8 }}>
          {all.length === 0 ? (
            <div style={{ fontSize: 13, opacity: 0.6, padding: 12 }}>No allergen tags on this menu yet.</div>
          ) : all.map(a => {
            const on = picked.includes(a);
            return (
              <button key={a} onClick={() => togglePick(a)} style={{
                padding: '9px 14px', borderRadius: 99, fontFamily: 'inherit', cursor: 'pointer',
                background: on ? '#ef4444' : 'transparent',
                color: on ? '#fff' : theme.fg,
                border: `1.5px solid ${on ? '#ef4444' : cardBdr}`,
                fontSize: 13, fontWeight: 700,
                textTransform: 'capitalize',
              }}>{on ? '✓ ' : ''}{a}</button>
            );
          })}
        </div>
        <div style={{ padding: '16px 22px calc(14px + env(safe-area-inset-bottom)) 22px', display: 'flex', gap: 10 }}>
          <button onClick={() => onSave([])} style={{
            padding: '12px 18px', borderRadius: 12,
            background: 'transparent', color: theme.fg, border: `1.5px solid ${cardBdr}`,
            fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
          }}>Clear all</button>
          <button onClick={() => onSave(picked)} style={{
            flex: 1, padding: '12px 18px', borderRadius: 12,
            background: theme.accent, color: contrastFg(theme.accent),
            border: 'none', fontSize: 14, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
          }}>Apply{picked.length ? ` (${picked.length})` : ''}</button>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// Loyalty modal — phone capture + SMS OTP verification via loyalty-otp edge function.
function LoyaltyModal({ theme, cardBdr, muted, companyId, locationId, onClose, onVerified }) {
  const [step, setStep] = useState('phone'); // phone | code | done
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [working, setWorking] = useState(false);
  const [err, setErr] = useState('');
  const [loyaltyData, setLoyaltyData] = useState(null);
  const timerRef = useRef(null);
  useEffect(() => () => { if (timerRef.current) clearTimeout(timerRef.current); }, []);

  const otpUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/loyalty-otp`;

  const sendCode = async () => {
    const cleaned = phone.replace(/[^\d+]/g, '');
    if (cleaned.length < 10) { setErr(activeCountry() === 'US' ? 'Enter a valid US mobile number.' : 'Enter a valid UK mobile number.'); return; }
    if (!companyId) { setErr('Unable to resolve venue. Please try again.'); return; }
    setErr(''); setWorking(true);
    try {
      const res = await fetch(otpUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'send', phone: cleaned, company_id: companyId, location_id: locationId }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
      setStep('code');
    } catch (e) {
      setErr(e?.message || 'Failed to send code. Please try again.');
    } finally {
      setWorking(false);
    }
  };

  const verify = async () => {
    const cleaned = code.replace(/\D/g, '');
    if (cleaned.length < 6) { setErr('Enter the 6-digit code from your text message.'); return; }
    setErr(''); setWorking(true);
    try {
      const res = await fetch(otpUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'verify', phone: phone.replace(/[^\d+]/g, ''), company_id: companyId, code: cleaned }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || 'Invalid code. Please try again.');
      if (j.verified) {
        setLoyaltyData(j);
        setStep('done');
        // Brief delay so user sees the success state before modal closes
        timerRef.current = setTimeout(() => {
          onVerified(phone.replace(/[^\d+]/g, ''), {
            customer: j.customer,
            loyalty: j.loyalty,
            giftCards: j.gift_cards,
            stampCards: j.stamp_cards,
            token: j.token,
          });
        }, 800);
      } else {
        throw new Error('Verification failed. Check the code and try again.');
      }
    } catch (e) {
      setErr(e?.message || 'Verification failed.');
    } finally {
      setWorking(false);
    }
  };

  return (
    <div onClick={onClose} style={{
      position: 'fixed', inset: 0, zIndex: 50, background: 'rgba(0,0,0,0.65)',
      display: 'flex', alignItems: 'flex-end', justifyContent: 'center',
    }}>
      <div onClick={e => e.stopPropagation()} style={{
        width: '100%', maxWidth: 460,
        background: theme.bg, color: theme.fg,
        borderRadius: '18px 18px 0 0', boxShadow: '0 -10px 40px rgba(0,0,0,0.3)',
      }}>
        <div style={{ padding: '14px 0 6px', display: 'flex', justifyContent: 'center' }}>
          <div style={{ width: 44, height: 5, borderRadius: 3, background: cardBdr }}/>
        </div>
        <div style={{ padding: '12px 24px 24px' }}>
          {step === 'done' ? (
            <>
              <div style={{ textAlign: 'center', padding: '20px 0' }}>
                <div style={{ fontSize: 48, marginBottom: 12 }}>✦</div>
                <div style={{ fontSize: 22, fontWeight: 900, color: theme.accent, marginBottom: 6 }}>
                  Welcome{loyaltyData?.customer?.name ? `, ${loyaltyData.customer.name.split(' ')[0]}` : ''}!
                </div>
                {loyaltyData?.loyalty?.points_balance > 0 && (
                  <div style={{ fontSize: 14, fontWeight: 700, color: theme.fg }}>
                    {loyaltyData.loyalty.points_balance} points available
                  </div>
                )}
                <div style={{ fontSize: 13, color: muted, marginTop: 8 }}>
                  You'll earn points on this order automatically.
                </div>
                {/* Wallet buttons */}
                {loyaltyData?.loyalty?.member_code && (
                  <div style={{ marginTop: 16, display: 'flex', gap: 8, justifyContent: 'center', flexWrap: 'wrap' }}>
                    <WalletButton type="apple" theme={theme} cardBdr={cardBdr}
                      token={loyaltyData.token}/>
                    <WalletButton type="google" theme={theme} cardBdr={cardBdr}
                      token={loyaltyData.token}/>
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <div style={{ fontSize: 24, fontWeight: 900, letterSpacing: '-0.02em', marginBottom: 4 }}>
                ✦ Loyalty rewards
              </div>
              <div style={{ fontSize: 13, color: muted, lineHeight: 1.55, marginBottom: 20 }}>
                Sign in with your phone to earn points on every order. We'll text you a code to confirm it's you. No spam — ever.
              </div>

              {step === 'phone' && (
                <>
                  <label style={{ fontSize: 11, fontWeight: 700, color: muted, textTransform: 'uppercase', letterSpacing: '0.05em', display: 'block', marginBottom: 6 }}>
                    Mobile number
                  </label>
                  <input type="tel" inputMode="tel"
                    placeholder={activeCountry() === 'US' ? activeRegionPack().phoneFormat : '07700 900000'}
                    value={phone}
                    onChange={e => { setPhone(e.target.value); setErr(''); }}
                    onKeyDown={e => { if (e.key === 'Enter') sendCode(); }}
                    style={inputStyle(theme, cardBdr)}/>
                  {err && <div style={{ fontSize: 12, color: '#ef4444', marginTop: 8 }}>{err}</div>}
                  <button onClick={sendCode} disabled={working} style={{
                    marginTop: 16, width: '100%', padding: '14px 18px', borderRadius: 12,
                    background: theme.accent, color: contrastFg(theme.accent),
                    border: 'none', fontSize: 15, fontWeight: 800, cursor: 'pointer',
                    fontFamily: 'inherit', opacity: working ? 0.6 : 1,
                  }}>
                    {working ? 'Sending…' : 'Send code'}
                  </button>
                </>
              )}

              {step === 'code' && (
                <>
                  <label style={{ fontSize: 11, fontWeight: 700, color: muted, textTransform: 'uppercase', letterSpacing: '0.05em', display: 'block', marginBottom: 6 }}>
                    Code sent to {phone}
                  </label>
                  <input type="text" inputMode="numeric" autoComplete="one-time-code"
                    placeholder="123456"
                    maxLength={6}
                    value={code}
                    onChange={e => { setCode(e.target.value); setErr(''); }}
                    onKeyDown={e => { if (e.key === 'Enter') verify(); }}
                    autoFocus
                    style={{ ...inputStyle(theme, cardBdr), textAlign: 'center', fontSize: 22, letterSpacing: '0.4em', fontWeight: 800 }}/>
                  {err && <div style={{ fontSize: 12, color: '#ef4444', marginTop: 8 }}>{err}</div>}
                  <button onClick={verify} disabled={working} style={{
                    marginTop: 16, width: '100%', padding: '14px 18px', borderRadius: 12,
                    background: theme.accent, color: contrastFg(theme.accent),
                    border: 'none', fontSize: 15, fontWeight: 800, cursor: 'pointer',
                    fontFamily: 'inherit', opacity: working ? 0.6 : 1,
                  }}>
                    {working ? 'Verifying…' : 'Verify & continue'}
                  </button>
                  <button onClick={() => { setStep('phone'); setErr(''); }} style={{
                    marginTop: 10, width: '100%', padding: '10px', background: 'transparent',
                    border: 'none', color: muted, fontSize: 12, cursor: 'pointer', fontFamily: 'inherit',
                    textDecoration: 'underline',
                  }}>← Use a different number</button>
                </>
              )}

              <div style={{ marginTop: 18, fontSize: 10, color: muted, lineHeight: 1.5 }}>
                By continuing you agree to receive a one-time text message at the number above.
                Standard rates may apply.
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// WalletButton — "Add to Apple Wallet" / "Add to Google Wallet" buttons.
// Calls the wallet-pass edge function to generate a .pkpass or Google save URL.
function WalletButton({ type, theme, cardBdr, token }) {
  const [busy, setBusy] = useState(false);
  const [available, setAvailable] = useState(false);
  const walletUrl = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1/wallet-pass`;
  const isApple = type === 'apple';

  // 5.12.346: only shown when that wallet is switched on (it never was, so the buttons did nothing).
  useEffect(() => {
    let live = true;
    walletAvailability(walletUrl).then(a => { if (live) setAvailable(!!a[type]); });
    return () => { live = false; };
  }, [walletUrl, type]);

  const handleClick = async () => {
    setBusy(true);
    try {
      await openWalletPass({ type, fnUrl: walletUrl, token });
    } catch (e) {
      console.warn(`[WalletButton] ${type} failed:`, e?.message);
      window.alert(e?.message || 'Could not make your card. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  // Same rule as the loyalty page: Apple on iPhone and desktop, Google on Android and desktop.
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isIOS = /iPhone|iPad|iPod/.test(ua);
  const isAndroid = /Android/.test(ua);
  if (isApple ? isAndroid : isIOS) return null;
  if (!available || !token) return null;
  return (
    <button onClick={handleClick} disabled={busy} style={{
      padding: '8px 16px', borderRadius: 8,
      background: isApple ? '#000' : '#fff',
      color: isApple ? '#fff' : '#000',
      border: `1px solid ${isApple ? '#000' : cardBdr}`,
      fontSize: 12, fontWeight: 700, cursor: busy ? 'wait' : 'pointer',
      fontFamily: 'inherit', opacity: busy ? 0.6 : 1,
      display: 'inline-flex', alignItems: 'center', gap: 6,
    }}>
      <Icon name="wallet" size={14} />
      {isApple ? 'Add to Apple Wallet' : 'Add to Google Wallet'}
    </button>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// ConfirmationModal — shown after a successful order. The kitchen receives
// the ticket at sent_at (collection time minus leadMin) — we just confirm
// to the customer.
function ConfirmationModal({ theme, cardBdr, muted, info, onClose }) {
  const whenLabel = info?.when
    ? localeString(new Date(info.when), { weekday: 'short', hour: '2-digit', minute: '2-digit' })
    : 'as soon as possible';
  return (
    <div onClick={onClose} style={{
      position: 'fixed', inset: 0, zIndex: 60, background: 'rgba(0,0,0,0.7)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 20,
    }}>
      <div onClick={e => e.stopPropagation()} style={{
        width: '100%', maxWidth: 460,
        background: theme.bg, color: theme.fg,
        borderRadius: 18, boxShadow: '0 20px 60px rgba(0,0,0,0.4)',
        padding: 32, textAlign: 'center',
      }}>
        <div style={{ marginBottom: 12, display: 'flex', justifyContent: 'center' }}><Icon name="checkCircle" size={56} /></div>
        <div style={{ fontSize: 24, fontWeight: 900, letterSpacing: '-0.02em', marginBottom: 8 }}>
          Order placed!
        </div>
        <div style={{ fontSize: 14, color: muted, lineHeight: 1.55, marginBottom: 20 }}>
          {info?.type === 'delivery' ? 'Delivery' : activeWord('Collection')} {info?.when ? 'scheduled for' : ''}
          {' '}<b style={{ color: theme.fg }}>{whenLabel}</b>.
          {' '}You'll receive a confirmation shortly.
        </div>
        {info?.id && (
          <div style={{
            padding: '10px 14px', borderRadius: 10,
            background: `${theme.accent}15`, border: `1px solid ${cardBdr}`,
            fontSize: 12, fontWeight: 700, marginBottom: 18,
          }}>
            Order ref: <span style={{ fontFamily: 'monospace', letterSpacing: '0.05em' }}>{info.id}</span>
          </div>
        )}
        <button onClick={onClose} style={{
          width: '100%', padding: '14px 18px', borderRadius: 12,
          background: theme.accent, color: contrastFg(theme.accent),
          border: 'none', fontSize: 14, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
        }}>Done</button>
      </div>
    </div>
  );
}

function inputStyle(theme, cardBdr) {
  return {
    width: '100%', padding: '14px 16px', borderRadius: 12,
    background: theme.isLight ? '#f5f5f7' : '#1f1f24',
    color: theme.fg, border: `1.5px solid ${cardBdr}`,
    fontSize: 15, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box',
  };
}

// ─────────────────────────────────────────────────────────────────────────────
function Hero({ theme, muted, leadMin, tableLabel }) {
  // Tall hero. Background image OR brand-colour gradient. Logo + name overlaid.
  // Stronger gradient + heavier text-shadows for legibility against any photo.
  // v5.5.146: tableLabel renders a prominent "TABLE T5" badge stacked under
  // the venue name when present. Wait-time + open pills sit inline alongside
  // each other on a single row, so the eye reads top→down: brand → table → state.
  const heroBg = theme.hero
    ? `linear-gradient(180deg, rgba(0,0,0,0.45) 0%, rgba(0,0,0,0.85) 100%), url(${theme.hero}) center/cover no-repeat`
    : `linear-gradient(135deg, ${theme.accent}, ${shade(theme.accent, -25)})`;
  const leadLabel = leadMin > 0
    ? `${leadMin < 60 ? `${leadMin} min` : `${Math.round(leadMin/60)} h`} ${tableLabel ? 'wait' : 'prep time'}`
    : null;
  return (
    <div style={{
      position: 'relative',
      height: tableLabel ? 320 : 280, background: heroBg, backgroundSize: 'cover',
      display: 'flex', flexDirection: 'column', justifyContent: 'flex-end',
      padding: '28px 24px',
      color: '#fff',
    }}>
      {/* Soft fade to page bg at the bottom */}
      <div style={{
        position: 'absolute', left: 0, right: 0, bottom: 0, height: 60,
        background: `linear-gradient(180deg, transparent, ${theme.bg})`,
        pointerEvents: 'none',
      }}/>
      <div style={{ position: 'relative', maxWidth: 1100, width: '100%', margin: '0 auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
          {theme.logo
            ? <img src={theme.logo} alt={theme.name} style={{
                height: tableLabel ? 60 : 72, width: 'auto', maxWidth: 240,
                borderRadius: 16, objectFit: 'contain',
                background: '#fff', padding: '8px 12px', boxSizing: 'border-box',
                boxShadow: '0 8px 24px rgba(0,0,0,0.4)', flexShrink: 0,
              }}/>
            : <div style={{
                width: tableLabel ? 70 : 84, height: tableLabel ? 70 : 84,
                borderRadius: 18,
                background: theme.accent, color: contrastFg(theme.accent),
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: 38, fontWeight: 900, border: '3px solid #fff',
                boxShadow: '0 8px 24px rgba(0,0,0,0.4)', flexShrink: 0,
              }}>{theme.name[0]}</div>
          }
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{
              fontSize: tableLabel ? 22 : 34,
              fontWeight: 800, letterSpacing: '-0.02em', lineHeight: 1.1,
              opacity: tableLabel ? 0.92 : 1,
              textShadow: '0 2px 12px rgba(0,0,0,0.6), 0 1px 2px rgba(0,0,0,0.5)',
            }}>{theme.name}</div>

            {/* v5.5.146: prominent table number — only when QR mode passed it. */}
            {tableLabel && (
              <div style={{
                marginTop: 6, fontSize: 38, fontWeight: 900,
                letterSpacing: '-0.025em', lineHeight: 1, color: '#fff',
                textShadow: '0 2px 14px rgba(0,0,0,0.7), 0 1px 2px rgba(0,0,0,0.5)',
              }}>
                <span style={{ fontSize: 14, opacity: 0.7, fontWeight: 700, letterSpacing: '0.12em', display: 'block', textTransform: 'uppercase', marginBottom: 2 }}>
                  Table
                </span>
                {tableLabel}
              </div>
            )}

            {/* Status pills — single inline row. */}
            <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
              <span style={{
                display: 'inline-flex', alignItems: 'center', gap: 6,
                padding: '5px 12px', borderRadius: 99,
                background: 'rgba(34,197,94,0.95)', color: '#fff',
                fontSize: 12, fontWeight: 800, letterSpacing: '0.02em',
              }}>● Open now</span>
              {leadLabel && (
                <span style={{
                  display: 'inline-flex', alignItems: 'center', gap: 6,
                  padding: '5px 12px', borderRadius: 99,
                  background: 'rgba(0,0,0,0.55)', color: '#fff',
                  fontSize: 12, fontWeight: 700,
                  border: '1px solid rgba(255,255,255,0.2)',
                  backdropFilter: 'saturate(180%) blur(8px)',
                  WebkitBackdropFilter: 'saturate(180%) blur(8px)',
                }}><Icon name="clock" size={14} />{leadLabel}</span>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

function ItemCard({ item, theme, cardBg, cardBdr, muted, onPick, variantInfo, is86 = false, stock = null, priceFor = null, defaultImage = null, unsafe = [] }) {
  // v5.11.81: a product with an allergen the guest asked to avoid is MARKED (dimmed, "Contains
  // ..."), never hidden: the kiosk's rule (lib/kioskAllergens.js), now on every customer channel.
  const marked = Array.isArray(unsafe) && unsafe.length > 0;
  const cardImage = productImage(item, defaultImage);
  // priceFor = the surface's price rule (the till's resolver for this channel and menu); the inline base read is only a last resort.
  const ownPrice = priceFor ? priceFor(item) : Number(item.pricing?.base ?? item.price ?? 0);
  const isVariantParent = !!variantInfo?.kids?.length;
  // Variant parents have base price 0; show "from £X" using cheapest child.
  const displayPrice = isVariantParent ? (variantInfo.fromPrice || 0) : ownPrice;
  // v5.11.108: the allergen FIELD as the shared chip row (never words typed in the description),
  // plus any avoided allergen only a size carries, so a marked card always says why.
  const chipIds = [...itemAllergenIds(item), ...(marked ? unsafe : [])];
  const diet = dietaryBadges(item); // GF/V/VG/DF chips — [] for untagged items (no visual change)
  return (
    <button onClick={is86 ? undefined : onPick} disabled={is86}
      className={is86 ? undefined : 'op-btn'}
      style={{
        display: 'flex', flexDirection: 'column',
        width: '100%', textAlign: 'left',
        padding: 0, borderRadius: 14, overflow: 'hidden',
        background: cardBg, border: `1px solid ${cardBdr}`,
        color: theme.fg, fontFamily: 'inherit',
        cursor: is86 ? 'not-allowed' : 'pointer',
        opacity: is86 ? 0.55 : (marked ? 0.7 : 1),
        filter: is86 ? 'grayscale(0.6)' : undefined,
        transition: 'transform .15s ease, box-shadow .15s ease',
        WebkitTapHighlightColor: 'transparent',
        position: 'relative',
      }}
      onMouseEnter={e => { if (!is86) { e.currentTarget.style.transform = 'translateY(-2px)'; e.currentTarget.style.boxShadow = '0 8px 24px rgba(0,0,0,0.08)'; } }}
      onMouseLeave={e => { e.currentTarget.style.transform = ''; e.currentTarget.style.boxShadow = ''; }}
    >
      {/* v5.5.141: clear OUT-OF-STOCK badge top-right when 86'd. */}
      {is86 && (
        <div style={{
          position: 'absolute', top: 10, right: 10, zIndex: 2,
          padding: '4px 10px', borderRadius: 99,
          background: '#1a1a1ad9', color: '#fff',
          fontSize: 10, fontWeight: 800, letterSpacing: '0.06em',
          textTransform: 'uppercase',
          backdropFilter: 'blur(4px)',
        }}>Out of stock</div>
      )}
      {/* v5.5.239: low-stock badge when tracked and remaining ≤ 40% of par */}
      {!is86 && stock && stock.remaining > 0 && stock.remaining / stock.par <= 0.4 && (
        <div style={{
          position: 'absolute', top: 10, right: 10, zIndex: 2,
          padding: '4px 10px', borderRadius: 99,
          background: '#f59e0bd9', color: '#fff',
          fontSize: 10, fontWeight: 800, letterSpacing: '0.04em',
          backdropFilter: 'blur(4px)',
        }}>Only {stock.remaining} left</div>
      )}
      {/* v5.5.891: real <img> with native lazy-loading — the background-image divs loaded
          EVERY menu photo eagerly at full upload resolution on first paint */}
      {cardImage && (
        <img src={cardImage} loading="lazy" decoding="async" alt=""
          style={{ width: '100%', height: 160, flexShrink: 0, objectFit: 'cover', display: 'block' }} />
      )}
      <div style={{ flex: 1, minWidth: 0, padding: 16, display: 'flex', flexDirection: 'column', gap: 4 }}>
        {/* 5.12.201 (Peter): bigger, easier to read card text on every ordering page. */}
        <div style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.3, textDecoration: is86 ? 'line-through' : undefined }}>
          {tItemName(item) || item.name}
        </div>
        {tItemDescription(item) && (
          <div style={{ fontSize: 15, color: muted, lineHeight: 1.45,
            display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden',
          }}>
            {tItemDescription(item)}
          </div>
        )}
        {/* v5.11.108: every allergen, wrapping, never cut off; the ones the guest asked to avoid
            stand out (the kiosk's rule, marked never hidden). */}
        <AllergenChips ids={chipIds} size="card" active={marked ? unsafe : null}
          palette={allergenPaletteFromTheme(theme)} style={{ marginTop: 4 }}/>
        <div style={{ flex: 1 }}/>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
          <div style={{ fontSize: 17, fontWeight: 800 }}>
            {isVariantParent && displayPrice > 0
              ? <><span style={{ fontSize: 13, opacity: 0.7, marginRight: 4 }}>from</span>{money(displayPrice)}</>
              : isVariantParent
                ? <span style={{ fontSize: 14, opacity: 0.7 }}>Various sizes</span>
                : <>{money(displayPrice)}</>}
          </div>
          {isVariantParent && (
            <span style={{
              padding: '2px 8px', borderRadius: 99,
              background: `${theme.accent}25`, color: theme.fg,
              fontSize: 10, fontWeight: 700,
            }}>SIZES</span>
          )}
          {diet.map(d => (
            <span key={d} title={DIET_LABELS[d]} style={{
              padding: '2px 8px', borderRadius: 99,
              background: '#e3f4e8', color: '#1e6b3a',
              fontSize: 10, fontWeight: 800, letterSpacing: '0.04em',
            }}>{d}</span>
          ))}
        </div>
      </div>
    </button>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// v5.5.147: ConfirmTableScreen — first thing a QR customer sees in confirm /
// free-type table modes. Pre-fills with the QR-encoded table id when present;
// "Change" or empty preset switches to a numeric input. Locked table mode
// skips this entirely (set tableConfirmed=true on mount).
// A tab row from qr_table_open_tabs carries a round COUNT; the old direct read carried the rounds.
const tabRoundCount = (t) => (Array.isArray(t?.rounds) ? t.rounds.length : (Number(t?.rounds) || 0));

function ConfirmTableScreen({ theme, cardBdr, muted, locationName, presetLabel, mode, onConfirm, openTabs = [], onSettleTab }) {
  const [editing, setEditing] = useState(mode === 'free' || !presetLabel);
  const [value, setValue] = useState(presetLabel || '');
  const heroBg = theme.hero
    ? `linear-gradient(180deg, rgba(0,0,0,0.45) 0%, rgba(0,0,0,0.85) 100%), url(${theme.hero}) center/cover no-repeat`
    : `linear-gradient(135deg, ${theme.accent}, ${shade(theme.accent, -25)})`;
  return (
    <div style={{
      minHeight: '100%', background: heroBg, color: '#fff',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      padding: '40px 20px', textAlign: 'center',
    }}>
      <div style={{ maxWidth: 440, width: '100%' }}>
        {theme.logo && (
          <img src={theme.logo} alt={locationName} style={{
            height: 72, width: 'auto', maxWidth: 280, borderRadius: 16, objectFit: 'contain',
            background: '#fff', padding: '10px 14px', boxSizing: 'border-box',
            boxShadow: '0 8px 28px rgba(0,0,0,0.4)', margin: '0 auto 18px',
          }}/>
        )}
        <div style={{ fontSize: 14, fontWeight: 700, opacity: 0.9, textShadow: '0 1px 4px rgba(0,0,0,0.4)' }}>
          Welcome to {locationName}
        </div>
        <div style={{ fontSize: 28, fontWeight: 900, letterSpacing: '-0.02em', marginTop: 8, marginBottom: 24,
          textShadow: '0 2px 12px rgba(0,0,0,0.6)',
        }}>
          {editing ? "What's your table number?" : "You're at"}
        </div>

        {!editing && (
          <>
            <div style={{
              fontSize: 76, fontWeight: 900, letterSpacing: '-0.03em',
              padding: '24px 24px',
              background: 'rgba(255,255,255,0.15)', borderRadius: 20,
              border: '2px solid rgba(255,255,255,0.4)',
              backdropFilter: 'saturate(180%) blur(12px)',
              WebkitBackdropFilter: 'saturate(180%) blur(12px)',
              marginBottom: 18,
            }}>
              Table {presetLabel}
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <button onClick={() => onConfirm(presetLabel)} className="op-btn-primary" style={{
                padding: '18px 22px', borderRadius: 14,
                background: 'rgba(255,255,255,0.95)', color: '#1a1a1a',
                border: 'none', fontSize: 16, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
                boxShadow: '0 6px 18px rgba(0,0,0,0.25)',
              }}>✓ Yes, that's me — start ordering</button>
              <button onClick={() => { setEditing(true); setValue(''); }} className="op-btn" style={{
                padding: '14px 22px', borderRadius: 14,
                background: 'rgba(255,255,255,0.18)', color: '#fff',
                border: '1px solid rgba(255,255,255,0.4)',
                fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
              }}>Wrong table — change</button>
              {/* v5.5.159: settle-from-start. If any tab is open at this
                  table (e.g. left open by an earlier guest), surface a
                  "Settle the bill" entry so anyone at the table can pay. */}
              {openTabs.length > 0 && onSettleTab && (
                <div style={{ marginTop: 18, padding: 14, background:'rgba(0,0,0,0.35)', borderRadius:14, border:'1px solid rgba(255,255,255,0.25)' }}>
                  <div style={{ fontSize:12, fontWeight:800, opacity:0.95, marginBottom:8, textTransform:'uppercase', letterSpacing:'0.05em' }}>
                    <Icon name="card" size={14} style={{ display: 'inline-block', verticalAlign: '-0.15em', marginRight: 6 }} />{activeText('Open [[bill]]')}{openTabs.length > 1 ? 's' : ''} at this table
                  </div>
                  {openTabs.map(t => (
                    <button key={t.tab_handle || t.payment_intent_id} onClick={() => onSettleTab(t)}
                      style={{
                        width:'100%', padding:'12px 14px', marginBottom:6, borderRadius:10,
                        background:'rgba(255,255,255,0.95)', color:'#1a1a1a', border:'none',
                        fontSize:14, fontWeight:800, cursor:'pointer', fontFamily:'inherit',
                        display:'flex', justifyContent:'space-between', alignItems:'center',
                      }}>
                      <span>Table {t.table_label} · {tabRoundCount(t)} round{tabRoundCount(t)===1?'':'s'}</span>
                      <span>{money(t.total)}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </>
        )}

        {editing && (
          <>
            <input type="text" inputMode="numeric" autoFocus
              value={value} onChange={e => setValue(e.target.value)}
              placeholder="e.g. 5"
              style={{
                width: '100%', padding: '22px 18px', borderRadius: 16,
                background: 'rgba(255,255,255,0.95)', color: '#1a1a1a',
                border: 'none', fontSize: 36, fontWeight: 900, fontFamily: 'inherit',
                outline: 'none', boxSizing: 'border-box', textAlign: 'center', letterSpacing: '0.02em',
                boxShadow: '0 6px 18px rgba(0,0,0,0.25)',
              }}/>
            <button onClick={() => value.trim() && onConfirm(value.trim())}
              disabled={!value.trim()} className={value.trim() ? 'op-btn-primary' : undefined}
              style={{
                marginTop: 14, width: '100%', padding: '18px 22px', borderRadius: 14,
                background: value.trim() ? 'rgba(255,255,255,0.95)' : 'rgba(255,255,255,0.4)',
                color: value.trim() ? '#1a1a1a' : '#888',
                border: 'none', fontSize: 16, fontWeight: 800,
                cursor: value.trim() ? 'pointer' : 'not-allowed', fontFamily: 'inherit',
              }}>
              ✓ Confirm — start ordering
            </button>
            <div style={{ fontSize: 12, opacity: 0.85, marginTop: 14, textShadow: '0 1px 3px rgba(0,0,0,0.4)' }}>
              Look at your table number — it's usually on a small card or sign on the table.
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ── colour utils ─────────────────────────────────────────────────────────────
// Colours reach us from Menu Appearance and have been saved BOTH with and
// without a leading hash ("#FEC5DC" and "FEC5DC"). A bare hex is not a valid
// CSS colour, so the browser silently drops the declaration: the online item
// sheet rendered fully transparent and the sticky bar fell back to white, while
// the rest of the page looked right because the newer theme pipeline repairs
// the value on its way through. Repair it here too, on read, so existing venues
// are fixed without anybody having to re-save. (v5.7.80)
// normaliseColour and isLightBackground moved to ./sheetTheme (10 Sep 2026).
function contrastFg(bgHex) {
  return isLightBackground(bgHex) ? '#0b0c10' : '#ffffff';
}
function shade(hex, percent) {
  if (!hex) return '#000';
  const c = hex.replace('#', '');
  const n = c.length === 3 ? c.split('').map(x => x + x).join('') : c;
  const r = Math.max(0, Math.min(255, parseInt(n.slice(0, 2), 16) + percent));
  const g = Math.max(0, Math.min(255, parseInt(n.slice(2, 4), 16) + percent));
  const b = Math.max(0, Math.min(255, parseInt(n.slice(4, 6), 16) + percent));
  return '#' + [r, g, b].map(x => x.toString(16).padStart(2, '0')).join('');
}
