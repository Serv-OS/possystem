// src/surfaces/catering/CateringSurface.jsx
//
// Customer-facing catering ordering site (Module 1, step 2). Reuses the online-ordering engine's
// item sheet + cart, with catering rules layered on: an EVENT DATE + TIME picker (not ASAP), lead-time
// (min/max days) + closed-date/hours gating, a per-day capacity gate, and an order minimum. Settings
// come from the catering_public_settings RPC (anon-safe; only returns when the site is enabled). Menus
// are read directly (anon, like the online site). Handoff → CateringCheckout for placement.

import { useEffect, useMemo, useRef, useState } from 'react';
import { venueDisplayName } from '../../lib/venueDisplayName';
import { supabase, ensureAuthToken } from '../../lib/supabase';
import { publicRead } from '../../lib/publicOrderClient';
import { assembleTaxProfiles } from '../../lib/rowMapping';
import { buildLocalTaxCtx, taxCtxHasConfig } from '../../lib/taxCompute';
import { loadCustomerRates, ratesGate, venueExpectsRates } from '../../lib/customerRates';
import { kitchenOverride, receiptOverride } from '../../lib/itemDisplay';
import { lineTaxRefsFor } from '../../lib/taxRefs';
import { lineCategories } from '../../lib/lineCategories';   // round 1 fix: a size counts under its product's categories, as on the till
import { resolveItemPrice, variantFromPrice, repriceCartLines, refusesNoPriceLine } from '../../lib/menuPricing';
import { isOptionOnlyItem } from '../../lib/menuRules';
import { cateringVisible } from '../../lib/cateringPricing';
import { comboPosOnly, comboHasSteps } from '../../lib/combo.js';
// 5.12.125 (Combos, stage 3): Mozz's "Build Your Own Package", built step by step with the guest.
import { comboCartLines, newComboId, comboPicksInBasket, replaceComboLines, removeBasketLine, basketCount } from '../../lib/online/comboCart';
import { combosReadyOn, menuHasStepCombos } from '../../lib/online/comboReady';
import { cateringMenuIdFor, cateringOrderMenuId } from '../../lib/cateringPricing';
import { sortCategoriesForMenu, menuById } from '../../lib/menuCategoryOrder';
// v5.11.81 (channel parity round 2): the kiosk's allergen rule (marked, never hidden), the venue's
// menu translations (shown only, the order keeps the English) and a paged menu read.
import { itemAllergenIds, unsafeAllergenIds } from '../../lib/kioskAllergens';
// v5.11.108: the one allergen chip row every surface shows (kiosk, online, QR, till).
import AllergenChips, { allergenPaletteFromTheme } from '../../components/AllergenChips.js';
import { useMenuText, itemName as tItemName, itemDescription as tItemDescription, categoryLabel as tCategoryLabel } from '../../lib/menuText';
import { loadMenuTranslationRows, customerMenuLang, applyMenuLang, languageLabel } from '../../lib/menuTextLoad';
import { readAllRows } from '../../lib/venueMenuRead';
// v5.11.93 (multi site stock Drop 2): the stock facts laid over the products; kcal where the venue shows calories.
import { withFacts, showCalories as venueShowsCalories, kcalWords, kcalNote } from '../../lib/menuStockFacts';
import OnlineItemSheet from '../online/OnlineItemSheet';
import OnlineComboSheet from '../online/OnlineComboSheet';
import OnlineCart from '../online/OnlineCart';
import CateringCheckout from './CateringCheckout';
import MenuHeader from '../menu/MenuHeader';
import { readTheme, deriveVars, FIXED, BODY_FONT, DISPLAY_FONT } from '../menu/menuTheme';
import { Icon } from '../../components/ServOSIcons';
import { currencySymbol } from '../../lib/currency';
import { venueText, venueWord } from '../../lib/venueWords';   // 5.12.310: UK and US words
import { localeDateString } from '../../lib/venueDates';

const FONT = '-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",system-ui,sans-serif';
// Customer surfaces must be their OWN scroll container — the operator app sets body{overflow:hidden},
// so a normal-flow div won't scroll. (Same pattern as OnlineSurface's ScrollShell.)
const shell = (theme) => ({ position: 'fixed', inset: 0, overflowY: 'auto', overflowX: 'hidden', WebkitOverflowScrolling: 'touch', background: theme?.bg || '#f5f5f5', color: theme?.fg || '#0f172a', fontFamily: FONT });
const fullCenter = { position: 'fixed', inset: 0, display: 'grid', placeItems: 'center', textAlign: 'center', padding: 24, background: '#f5f5f5', color: '#0f172a', fontFamily: FONT };
const center = { maxWidth: 980, margin: '0 auto', padding: '0 16px' };
// 5.12.57: the symbol of the currency given (unknown codes no longer read as pounds).
const money = (n, cur) => `${currencySymbol(cur)}${Number(n || 0).toFixed(2)}`;
const DOW = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const addDays = (n) => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d; };
const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const isLightBackground = (hex) => { if (!hex) return true; const c = String(hex).replace('#', ''); const n = c.length === 3 ? c.split('').map((x) => x + x).join('') : c; if (n.length !== 6) return true; const r = parseInt(n.slice(0, 2), 16), g = parseInt(n.slice(2, 4), 16), b = parseInt(n.slice(4, 6), 16); return (0.299 * r + 0.587 * g + 0.114 * b) > 128; };

// Database fence stage 1 (contract C11): the day's catering load (count and value of the
// non cancelled orders) from catering_day_load, never the order rows themselves.
// FENCE STAGE 1 FALLBACK: today's direct read, only while catering_day_load does not exist.
async function cateringDayLoad(opsId, date) {
  const res = await publicRead('catering_day_load', { p_location_id: String(opsId), p_date: date },
    () => supabase.from('order_queue').select('total, status').eq('location_id', opsId).eq('source', 'catering').eq('event_date', date));
  if (res.legacy) {
    const rows = (res.data || []).filter((r) => r.status !== 'cancelled');
    return { count: rows.length, value: rows.reduce((s, r) => s + Number(r.total || 0), 0) };
  }
  const row = Array.isArray(res.data) ? res.data[0] : res.data;
  return { count: Number(row?.order_count) || 0, value: Number(row?.order_value) || 0 };
}

export default function CateringSurface({ location }) {
  const opsId = location.ops_location_id || location.id;
  const [boot, setBoot] = useState({ loading: true, error: null });
  const [cfg, setCfg] = useState(null);
  const [items, setItems] = useState([]);
  const [cats, setCats] = useState([]);
  const [catMenus, setCatMenus] = useState([]);   // 5.12.167: the chosen menus' rows (their category order)
  const [taxRates, setTaxRates] = useState([]);
  // v5.11.81 (channel parity, confirmed minor): the rates gate online and QR have (8 Oct 2026). The
  // rates are loaded on their own (lib/customerRates.js: the session first, an error or an empty
  // answer read again) into a STATE the checkout gates payment on; catering read them once with the
  // menu and took a failed read as no tax, so a sale could be booked with no VAT.
  const [ratesState, setRatesState] = useState('loading');
  const [ratesAttempt, setRatesAttempt] = useState(0);
  // v5.7.33: tax profiles + lines, delivered dark alongside taxRates - handed to
  // the cart/checkout ready for the profiles cutover, unused by any calculation.
  const [taxProfiles, setTaxProfiles] = useState([]);
  const [taxCatRows, setTaxCatRows] = useState([]);                              // v5.7.34: unfiltered, for the tax cascade
  const [venueDefaultTaxProfileId, setVenueDefaultTaxProfileId] = useState(null); // v5.7.34: locations.default_tax_profile_id
  const [eightySix, setEightySix] = useState([]);
  const [stockLevels, setStockLevels] = useState({});   // v5.6.69: { itemId: { par, remaining } }
  const [instGroupDefs, setInstGroupDefs] = useState([]);
  const [cart, setCart] = useState([]);
  const [openItem, setOpenItem] = useState(null);
  // 5.12.125: a Combo built from steps is offered once the server values its picks (SQL 20261217a).
  const [combosReady, setCombosReady] = useState(false);
  const [comboEdit, setComboEdit] = useState(null);
  const [showCart, setShowCart] = useState(false);
  const [activeAllergens, setActiveAllergens] = useState([]);   // customer-picked allergens to MARK (v5.11.81: never hidden)
  const [showAllergyPicker, setShowAllergyPicker] = useState(false);
  // v5.11.81: the venue's menu in the guest's browser language when it has one (as the kiosk,
  // online and QR pages); the pill switches back to English. The order stays in English.
  useMenuText();
  const [menuLangOffer, setMenuLangOffer] = useState(null);
  const [menuLang, setMenuLang] = useState('en');
  useEffect(() => {
    let alive = true;
    const want = customerMenuLang(typeof navigator !== 'undefined' ? (navigator.languages || [navigator.language]) : []);
    if (!want || !opsId || !supabase) return undefined;
    (async () => {
      await ensureAuthToken().catch(() => null);
      const rows = await loadMenuTranslationRows(supabase, opsId, want);
      if (!alive || !Array.isArray(rows) || !rows.length) return;
      setMenuLangOffer({ lang: want, rows });
      setMenuLang(want);
    })();
    return () => { alive = false; };
  }, [opsId]);
  useEffect(() => { applyMenuLang(menuLang, menuLangOffer); }, [menuLang, menuLangOffer]);
  useEffect(() => () => applyMenuLang('en', null), []);
  const [fulfilment, setFulfilment] = useState(null);   // 'collection' | 'delivery'
  const [eventDate, setEventDate] = useState('');
  const [eventTime, setEventTime] = useState('');
  const [dayLoad, setDayLoad] = useState(null);          // { count, value }
  const [nextDate, setNextDate] = useState(null);        // suggested next free date when the chosen one is full
  const [checkout, setCheckout] = useState(false);
  const [branding, setBranding] = useState(null);
  const [showKcal, setShowKcal] = useState(false);   // v5.11.93: the venue's Show calories setting
  const [notice, setNotice] = useState('');     // why checkout is blocked (shown on the event card)
  const eventRef = useRef(null);

  // 5.12.57: the venue's own currency first. The catering settings had their own, defaulting to GBP, and
  // the checkout charged in it, so a US venue could take pounds.
  const cur = String(location.currency || cfg?.currency || 'gbp').toLowerCase();
  // Themeable menu (prototype design system): one brand colour drives the palette via CSS vars.
  const mt = useMemo(() => readTheme(branding), [branding]);
  const vars = useMemo(() => deriveVars(mt.brandColor, mt.bodyBg), [mt.brandColor, mt.bodyBg]);
  // `theme` keeps the (unchanged) card/checkout internals working; brand unified to the menu brand colour.
  const theme = useMemo(() => ({ brand: mt.brandColor, bg: '#ffffff', fg: FIXED.ink, accent: mt.brandColor, logo: mt.logoUrl, hero: mt.headerImageUrl, name: location.name || 'Catering', isLight: true }), [mt, location.name]);

  useEffect(() => {
    (async () => {
      try {
        await ensureAuthToken();
        const { data: settings } = await supabase.rpc('catering_public_settings', { p_location: opsId });
        if (!settings) { setBoot({ loading: false, error: 'unavailable' }); return; }
        setCfg(settings);
        setFulfilment(settings.takeout_enabled ? 'collection' : settings.delivery_enabled ? 'delivery' : null);
        // Categories shown = those linked to the chosen menus; items + tax read directly (anon).
        const menuIds = settings.menu_ids || [];
        const [{ data: linkRows }, { data: itemRows }, { data: catRows }, { data: taxRows }, { data: e86 }, { data: pushRow }, { data: brandRow }, { data: stockRows }, { data: profRows }, { data: lineRows }] = await Promise.all([
          menuIds.length ? supabase.from('menu_category_links').select('category_id').in('menu_id', menuIds) : Promise.resolve({ data: [] }),
          // v5.11.81: every row, page by page (one read stops at the Data API's 1,000 row cap).
          readAllRows(() => supabase.from('menu_items').select('*').eq('location_id', opsId).eq('archived', false).order('sort_order').order('id'))
            .then((r) => ({ data: r.rows || [] })),
          supabase.from('menu_categories').select('*').eq('location_id', opsId).order('sort_order'),
          supabase.from('tax_rates').select('id, name, rate, type, active, is_default').eq('location_id', opsId),
          supabase.from('eighty_six').select('item_id').eq('location_id', opsId),
          supabase.from('config_pushes').select('snapshot->instructionGroupDefs').eq('location_id', opsId).order('created_at', { ascending: false }).limit(1).maybeSingle(), // v5.5.891: defs only, not the whole menu snapshot
          // v5.7.34: default_tax_profile_id rides the branding read — the venue
          // default the reviewer flagged missing (cascade step 4 on this surface).
          // v5.11.93: pos_settings rides it too (Show calories).
          supabase.from('locations').select('receipt_branding, default_tax_profile_id, pos_settings').eq('id', opsId).maybeSingle(),
          // v5.6.69: stock levels — OnlineItemSheet's numeric option cap (v5.5.872)
          // was INERT on catering because stockLevels was never passed.
          supabase.from('stock_levels').select('item_id, par, remaining').eq('location_id', opsId),
          // v5.7.33: tax profiles + lines (anon SELECT), delivery only - unused by
          // any calculation today. Category/item assignments already ride the raw
          // menu_categories / menu_items select('*') reads above (tax_profile_id).
          supabase.from('tax_profiles').select('*').eq('location_id', opsId).order('sort_order'),
          supabase.from('tax_profile_lines').select('*').eq('location_id', opsId).order('sort_order'),
        ]);
        const allow = new Set((linkRows || []).map((l) => l.category_id));
        // Match the POS rule (v4.7.6): a category is in a chosen menu if that menu is its
        // PRIMARY home (menu_id) OR it's joined via menu_category_links. Links-only checking
        // dropped home-menu categories with no link row (same bug OnlineSurface had, v5.5.786).
        // 5.12.167: the catering menu's own order of its top categories (lib/menuCategoryOrder.js).
        // A read that fails keeps the old order.
        if (menuIds.length) {
          supabase.from('menus').select('*').in('id', menuIds)
            .then(({ data }) => setCatMenus(Array.isArray(data) ? data : []), () => {});
        }
        setCats((catRows || []).filter((c) =>
          !menuIds.length || menuIds.includes(c.menu_id) || allow.has(c.id) || (c.parent_id && allow.has(c.parent_id))));
        // v5.11.93 (multi site stock Drop 2): the stock facts laid over the products (the allergens
        // the recipe at this site adds, kcal); a failed facts read keeps the typed rows.
        setItems(await withFacts(supabase, opsId, itemRows || []));
        setShowKcal(venueShowsCalories(brandRow?.pos_settings));
        // v5.11.81: a good first read is taken at once; anything else is left to the loader below.
        if (Array.isArray(taxRows) && taxRows.length) { setTaxRates(taxRows.filter((r) => r && r.active !== false)); setRatesState('ok'); }
        // v5.7.33: both reads must have succeeded - never keep line-less profiles.
        if (Array.isArray(profRows) && Array.isArray(lineRows)) {
          setTaxProfiles(assembleTaxProfiles(profRows, lineRows));
        }
        // v5.7.34: UNFILTERED category rows + the venue default for the seam's
        // cascade (the display `cats` above are menu-filtered).
        setTaxCatRows(catRows || []);
        setVenueDefaultTaxProfileId(brandRow?.default_tax_profile_id ?? null);
        setEightySix((e86 || []).map((r) => r.item_id));
        const counts = {};
        (stockRows || []).forEach((r) => { counts[r.item_id] = { par: r.par, remaining: r.remaining }; });
        setStockLevels(counts);
        setInstGroupDefs(pushRow?.instructionGroupDefs || []); // v5.5.891: row IS { instructionGroupDefs }
        setBranding(location.online_branding || brandRow?.receipt_branding || null);
        setBoot({ loading: false, error: null });
      } catch (e) { setBoot({ loading: false, error: e?.message || 'failed' }); }
    })();
    // 19 Oct 2026 (v5.11.78, channel parity): 86 changes arrive live, as on the online page (the
    // same eighty_six channel), so an item switched off while a guest browses greys out at once.
    let e86chan = null;
    if (supabase && opsId) {
      e86chan = supabase.channel(`catering-86:${opsId}`)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'eighty_six', filter: `location_id=eq.${opsId}` }, (payload) => {
          const id = payload.new?.item_id || payload.old?.item_id;
          if (!id) return;
          if (payload.eventType === 'INSERT') setEightySix((prev) => (prev.includes(id) ? prev : [...prev, id]));
          else if (payload.eventType === 'DELETE') setEightySix((prev) => prev.filter((x) => x !== id));
        }).subscribe();
    }
    return () => { try { if (e86chan) supabase.removeChannel(e86chan); } catch { /* best effort */ } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Capacity look-up for the chosen date (count of catering orders / their value).
  useEffect(() => {
    if (!eventDate || !cfg) { setDayLoad(null); return; }
    let live = true;
    (async () => {
      const load = await cateringDayLoad(opsId, eventDate);
      if (!live) return;
      setDayLoad(load);
    })();
    return () => { live = false; };
  }, [eventDate, cfg, opsId]);

  const subtotal = useMemo(() => cart.reduce((s, l) => s + (l.price + (l.mods || []).reduce((m, x) => m + (Number(x.price) || 0), 0)) * (l.qty || 1), 0), [cart]);

  // 19 Oct 2026 (v5.11.78, channel parity): catering prices like the till (lib/menuPricing.js
  // resolveItemPrice): the Collection or Delivery price, then the catering menu's tier, then base
  // (lib/cateringPricing.js picks the menu: the one chosen in catering settings, or the item's own
  // category's menu when several are chosen). It priced from base only, so the same Half was 3.02
  // on the online page for collection and 2.85 here, a 50.00 delivery platter 90.00 here, and an
  // item priced only on the catering menu's tier sold for 0.00. Timed menus stay out: an event
  // days ahead is not on today's schedule.
  const priceChannel = fulfilment || 'collection';
  const menuIdOf = (it) => cateringMenuIdFor(it, { menuIds: cfg?.menu_ids || [], items, categories: taxCatRows });
  const priceFor = (it) => resolveItemPrice(it, priceChannel, menuIdOf(it));
  const cardPrice = (it) => variantFromPrice(it, items, priceChannel, menuIdOf(it)) ?? priceFor(it);
  // Collection <-> Delivery reprices the basket, as the online page does (repriceCartLines).
  useEffect(() => {
    setCart((c) => {
      const n = repriceCartLines(c, items, priceChannel, menuIdOf);
      return n.some((l, i) => l !== c[i]) ? n : c;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [priceChannel, items, cfg, taxCatRows]);

  // 5.12.125: a menu with a Combo built from steps asks once whether the server values its picks.
  useEffect(() => {
    if (combosReady || !menuHasStepCombos(items)) return undefined;
    let alive = true;
    combosReadyOn(supabase).then((yes) => { if (alive && yes) setCombosReady(true); });
    return () => { alive = false; };
  }, [items, combosReady]);

  // Allergen vocabulary across the catering menu (for the filter chips).
  const knownAllergens = useMemo(() => {
    const set = new Set();
    (items || []).forEach((i) => itemAllergenIds(i).forEach((a) => a && set.add(a)));
    return [...set].sort();
  }, [items]);

  // Hide items containing any picked allergen (mirrors online/kiosk). Applied everywhere itemsForCat
  // is used — the sticky category nav + the section render — so a fully-filtered category disappears.
  // 19 Oct 2026 (v5.11.78, channel parity): an option only sub item (oat milk, a donut in a box) is
  // never sold as a product, the till's rule (lib/menuRules.js isOptionOnlyItem) and the server's
  // (place_public_order counts such a line as unknown, so a guest who paid in full came out
  // "Payment short" with no sale in the reports). 22 such rows showed as cards on live catering menus.
  // v5.11.81 (channel parity round 2): allergens are MARKED, never hidden, the kiosk's rule (Peter's
  // kiosk decision 11), on every customer channel: the card says what it contains and the item sheet
  // warns before it is added (unsafeFor, OnlineItemSheet avoidAllergens).
  const itemsForCat = (catId) => items.filter((i) =>
    (i.cat === catId || (Array.isArray(i.cats) && i.cats.includes(catId))) && !i.parent_id && !isOptionOnlyItem(i) &&
    cateringVisible(i, fulfilment, { comboSteps: combosReady }));
  const unsafeFor = (item) => unsafeAllergenIds(item, activeAllergens, items.filter((k) => k.parent_id === item.id));
  // v5.5.743: match OnlineSurface exactly — show only TOP-LEVEL categories (no sub-categories) in the
  // nav + sections, sorted by (sort_order||0) with a stable tie-break. Catering was rendering every
  // category (incl. sub-categories like "Steaks") in raw DB order, so a sub surfaced first. Both
  // surfaces now list the same top categories in the same order.
  const topCats = useMemo(
    () => sortCategoriesForMenu((cats || []).filter((c) => !c.parent_id), menuById(catMenus, cateringOrderMenuId(cfg?.menu_ids || []) || (cfg?.menu_ids || [])[0])),
    [cats, catMenus, cfg]
  );
  const limitFor = (id) => (cfg?.item_limits || {})[id] || {};
  const is86 = (id) => eightySix.includes(id) || limitFor(id).max === 0;   // max 0 = operator-hidden (86)
  const addToCart = (item, mods, qty, notes = '') => {
    // 5.12.123 (lib/combo.js): a Combo with steps is never added as a plain line: it goes in through
    // addCombo (5.12.125) once the server values its picks, and is not listed before that.
    if (comboPosOnly(item)) { alert(`Sorry, ${item.menu_name || item.name} cannot be ordered here yet. Please call us to order it.`); return; }
    const lim = limitFor(item.id);
    let q = qty;
    if (lim.min) q = Math.max(q, lim.min);                                  // bump up to the per-item minimum
    if (lim.max != null) {
      const existing = cart.filter((l) => l.itemId === item.id).reduce((s, l) => s + (l.qty || 1), 0);
      const room = lim.max - existing;
      if (room <= 0) { alert(`You've reached the maximum (${lim.max}) for ${item.menu_name || item.name}.`); return; }
      q = Math.min(q, room);
    }
    const price = priceFor(item);
    // v5.11.81: a row with no price set is never sold for 0.00 (the till's rule, menuPricing).
    const optionsEach = (mods || []).reduce((s0, m) => s0 + (Number(m?.price) || 0) * Math.max(1, Number(m?.qty) || 1), 0);
    if (refusesNoPriceLine(item, priceChannel, menuIdOf(item), price + optionsEach)) { alert(`Sorry, ${item.menu_name || item.name} cannot be ordered right now.`); return; }
    setCart((c) => [...c, { uid: `${item.id}-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, itemId: item.id, name: item.menu_name || item.name, kitchenName: kitchenOverride(item), receiptName: receiptOverride(item), ...lineCategories(item, items), parentId: item.parent_id || null, ...lineTaxRefsFor(item, items), price, qty: q, mods, notes }]);
  };

  // 5.12.125: a finished Combo goes in as its own line (the set price, never to the kitchen) and one
  // line per pick (lib/online/comboCart.js). The catering limits count it as they count any line: the
  // Combo against its own, and each pick against its product's (the kitchen makes it all the same).
  const addCombo = (item, picks) => {
    if (!combosReady || !cateringVisible(item, fulfilment, { comboSteps: true })) { alert(`Sorry, ${item.menu_name || item.name} cannot be ordered here.`); return; }
    if (refusesNoPriceLine(item, priceChannel, menuIdOf(item), priceFor(item))) { alert(`Sorry, ${item.menu_name || item.name} cannot be ordered right now.`); return; }
    const editing = comboEdit && cart.some((l) => l.comboId === comboEdit) ? comboEdit : null;
    // Its own 86 and daily count, less the ones already in the basket (review of 27 Nov 2026).
    const held = cart.filter((l) => l.itemId === item.id && l.comboId !== editing).reduce((s, l) => s + (l.qty || 1), 0);
    const own = stockLevels[item.id];
    if (is86(item.id) || (own && typeof own.remaining === 'number' && own.remaining - held < 1)) { alert(`Sorry, ${item.menu_name || item.name} is sold out.`); return; }
    const lines = comboCartLines({ item, picks, rows: items, priceFor, comboId: editing || newComboId() });
    const others = editing ? cart.filter((l) => l.comboId !== editing) : cart;
    for (const l of lines) {
      const lim = limitFor(l.itemId);
      if (lim.max == null) continue;
      const n = [...others, ...lines].filter((x) => x.itemId === l.itemId).reduce((s, x) => s + (x.qty || 1), 0);
      if (n > lim.max) { alert(`You've reached the maximum (${lim.max}) for ${l.name}.`); return; }
    }
    setCart((c) => (editing ? replaceComboLines(c, editing, lines) : [...c, ...lines]));
    setComboEdit(null);
    setOpenItem(null);
  };

  // v5.7.34: the unified seam's tax context — this surface's own fetches
  // (profiles + raw tax_profile_id columns + venue default) in one object.
  // v5.11.81: the loader re-reads an empty or failed answer (the boot read may have gone out
  // before the session); 'ok' from the boot read stands. ratesAttempt re-runs it (Try again).
  useEffect(() => {
    let alive = true;
    if (!opsId || !supabase || boot.loading || (ratesState === 'ok' && ratesAttempt === 0)) return undefined;
    (async () => {
      const r = await loadCustomerRates({
        waitForSession: ensureAuthToken,
        readRates: () => supabase.from('tax_rates').select('id, name, rate, type, active, is_default').eq('location_id', opsId),
      });
      if (!alive) return;
      if (r.status === 'ok') setTaxRates(r.rates);
      setRatesState(r.status);
      if (r.status !== 'ok') console.warn('[CateringSurface] tax rates not loaded:', r.status, r.error?.message);
    })();
    return () => { alive = false; };
  }, [opsId, ratesAttempt, boot.loading]); // eslint-disable-line react-hooks/exhaustive-deps
  const retryRates = () => { setRatesState('loading'); setRatesAttempt((n) => n + 1); };

  const taxCtx = useMemo(() => buildLocalTaxCtx({
    taxProfiles, menuItems: items, menuCategories: taxCatRows,
    venueDefaultProfileId: venueDefaultTaxProfileId, taxRates,
  }), [taxProfiles, items, taxCatRows, venueDefaultTaxProfileId, taxRates]);
  // The gate: payment waits while the rates load, and never opens on a failed load at a venue that has tax.
  const vatGate = useMemo(() => ratesGate({ ratesState, expectsRates: venueExpectsRates(items), hasTaxConfig: taxCtxHasConfig(taxCtx) }), [ratesState, items, taxCtx]);

  // Date gating
  const minDays = Number(cfg?.lead_time_min_days ?? 0);
  const maxDays = Number(cfg?.lead_time_max_days ?? 60);
  const dateMin = iso(addDays(minDays));
  const dateMax = iso(addDays(maxDays));
  const dateClosed = (dStr) => {
    if (!dStr) return false;
    if ((cfg?.closures || []).includes(dStr)) return true;
    const dow = DOW[new Date(dStr + 'T00:00:00').getDay()];
    const h = (cfg?.hours || {})[dow];
    return h?.closed === true;
  };
  const capLimit = eventDate ? (cfg?.capacity_overrides?.[eventDate] ?? cfg?.capacity_per_day) : null;
  const atCapacity = useMemo(() => {
    if (!dayLoad || capLimit == null || capLimit === '') return false;
    if (cfg.capacity_mode === 'value') return dayLoad.value >= Number(capLimit) / 100;
    return dayLoad.count >= Number(capLimit);
  }, [dayLoad, capLimit, cfg]);

  // When the chosen date is full, scan forward (within range, skipping closed dates) for the next free day.
  useEffect(() => {
    if (!atCapacity || !eventDate || !cfg) { setNextDate(null); return; }
    let live = true;
    (async () => {
      const start = new Date(eventDate + 'T00:00:00'); const end = new Date(dateMax + 'T00:00:00');
      let found = null;
      for (let i = 1; i <= 21 && !found; i++) {
        const d = new Date(start); d.setDate(start.getDate() + i);
        if (d > end) break;
        const ds = iso(d);
        if (dateClosed(ds)) continue;
        const lim = cfg.capacity_overrides?.[ds] ?? cfg.capacity_per_day;
        if (lim == null || lim === '') { found = ds; break; }
        const load = await cateringDayLoad(opsId, ds);
        const used = cfg.capacity_mode === 'value' ? load.value : load.count;
        const cap = cfg.capacity_mode === 'value' ? Number(lim) / 100 : Number(lim);
        if (used < cap) found = ds;
      }
      if (live) setNextDate(found);
    })();
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [atCapacity, eventDate, cfg, opsId]);

  const minOrder = (cfg?.order_minimum_minor ?? 0) / 100;
  const belowMin = subtotal < minOrder;
  const dateProblem = !eventDate ? 'Pick an event date' : dateClosed(eventDate) ? 'We’re closed on that date — pick another' : atCapacity ? 'That date is fully booked — please choose another' : !eventTime ? 'Pick an event time' : null;
  const canCheckout = cart.length > 0 && !dateProblem && !belowMin && fulfilment;

  // Try to go to checkout; if blocked, say WHY and scroll to the event card (don't silently close).
  const goCheckout = () => {
    if (cart.length === 0) return;
    const reason = !fulfilment ? venueText('Choose [[collection]] or delivery.', cur)
      : !eventDate ? 'Please pick an event date.'
      : dateClosed(eventDate) ? 'We’re closed on that date — please pick another.'
      : atCapacity ? 'That date is fully booked — please choose another date.'
      : !eventTime ? 'Please pick an event time.'
      : belowMin ? `Your order is below the ${money(minOrder, cur)} minimum — add a little more.`
      : null;
    setShowCart(false);
    if (reason) { setNotice(reason); try { eventRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch {} return; }
    setNotice(''); setCheckout(true);
  };
  useEffect(() => { if (canCheckout && notice) setNotice(''); }, [canCheckout, notice]);

  if (boot.loading) return <div style={fullCenter}>Loading…</div>;
  if (boot.error === 'unavailable') return <div style={fullCenter}><div><div style={{ display: 'flex', justifyContent: 'center' }}><Icon name="utensils" size={40} /></div><h2>Catering isn’t available right now</h2><div style={{ color: '#64748b' }}>Please contact {location.name} directly.</div></div></div>;
  if (boot.error) return <div style={fullCenter}>Couldn’t load catering. Please try again.</div>;

  if (checkout) return (
    <CateringCheckout
      location={location} cfg={cfg} cart={cart} taxRates={taxRates} taxCtx={taxCtx} theme={theme} cur={cur}
      vatGate={vatGate} onRetryRates={retryRates}
      fulfilment={fulfilment} eventDate={eventDate} eventTime={eventTime} subtotal={subtotal}
      menuId={cateringOrderMenuId(cfg?.menu_ids || [])}
      onBack={() => setCheckout(false)}
    />
  );

  return (
    <div style={{ ...vars, position: 'fixed', inset: 0, overflowY: 'auto', overflowX: 'hidden', WebkitOverflowScrolling: 'touch', containerType: 'inline-size', background: 'var(--bg)', color: 'var(--ink)', fontFamily: BODY_FONT }}>
      <MenuHeader theme={mt} name={venueDisplayName(location, 'Catering')} pills={[{ label: cfg.banner_message || 'Catering · Pre-order' }]} max={980} />

      {/* Sticky category chooser — scrolls to each menu section */}
      {topCats.filter((c) => itemsForCat(c.id).length).length > 1 && (
        <div style={{ position: 'sticky', top: 0, zIndex: 8, background: theme.bg, borderBottom: '1px solid #e2e8f0' }}>
          <div style={{ ...center, padding: '8px 16px', overflowX: 'auto', whiteSpace: 'nowrap', WebkitOverflowScrolling: 'touch', scrollbarWidth: 'none', msOverflowStyle: 'none' }}>
            {topCats.map((c) => {
              if (!itemsForCat(c.id).length) return null;
              return <button key={c.id} onClick={() => document.getElementById(`cat-${c.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' })} style={{ display: 'inline-block', padding: '7px 13px', marginRight: 6, borderRadius: 99, background: 'transparent', color: theme.brand, border: `1.5px solid ${theme.brand}`, fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>{tCategoryLabel(c) || c.name}</button>;
            })}
          </div>
        </div>
      )}

      <div style={{ ...center, paddingTop: 16, paddingBottom: 120 }}>
        {/* Event details */}
        <div ref={eventRef} style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, padding: 16, marginBottom: 16, scrollMarginTop: 12 }}>
          <div style={{ fontWeight: 800, marginBottom: 10 }}>Your event</div>
          {notice && <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', borderRadius: 10, padding: '8px 12px', fontSize: 13, fontWeight: 600, marginBottom: 10 }}>{notice}</div>}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
            <div><label style={lbl}>Event date</label><input type="date" min={dateMin} max={dateMax} value={eventDate} onChange={(e) => setEventDate(e.target.value)} style={inp} /></div>
            <div><label style={lbl}>Event time</label><input type="time" value={eventTime} onChange={(e) => setEventTime(e.target.value)} style={inp} /></div>
          </div>
          {(cfg.takeout_enabled && cfg.delivery_enabled) && (
            <div style={{ marginTop: 12 }}><label style={lbl}>How would you like it?</label>
              <div style={{ display: 'flex', gap: 8 }}>
                {['collection', 'delivery'].map((f) => <button key={f} onClick={() => setFulfilment(f)} style={{ ...pill, ...(fulfilment === f ? { background: theme.brand, color: '#fff', borderColor: theme.brand } : {}) }}>{f === 'collection' ? venueWord('Collection', cur) : 'Delivery'}</button>)}
              </div>
            </div>
          )}
          <div style={{ fontSize: 12, color: '#64748b', marginTop: 8 }}>
            Orders {minDays > 0 ? `at least ${minDays} day${minDays === 1 ? '' : 's'} ahead` : 'for upcoming dates'}{maxDays ? `, up to ${maxDays} days out` : ''}. Minimum order {money(minOrder, cur)}.
            {eventDate && dateProblem && <span style={{ color: '#dc2626', fontWeight: 700 }}> · {dateProblem}</span>}
          </div>
          {atCapacity && nextDate && <button onClick={() => setEventDate(nextDate)} style={{ ...pill, marginTop: 8, fontSize: 12.5, borderColor: theme.brand, color: theme.brand }}>Next available: {localeDateString(new Date(nextDate + 'T00:00:00'), undefined, cur)} — use this date</button>}
        </div>

        {/* v5.11.81: menu language, only when the venue has the guest's language */}
        {menuLangOffer && (
          <div style={{ marginBottom: 10 }}>
            <button onClick={() => setMenuLang(menuLang === 'en' ? menuLangOffer.lang : 'en')} style={{ ...pill }}>
              {languageLabel(menuLang === 'en' ? menuLangOffer.lang : 'en')}
            </button>
          </div>
        )}
        {/* v5.11.93 (multi site stock Drop 2): the 2,000 kcal line once, where the venue shows calories. */}
        {showKcal && <div style={{ marginBottom: 10, fontSize: 12.5, color: '#64748b', fontWeight: 600 }}>{kcalNote(null, cur) /* 5.12.57: the venue's own currency: FDA line at a US venue */}</div>}
        {/* Allergy filter — only when the menu carries allergen tags */}
        {knownAllergens.length > 0 && (
          <div style={{ marginBottom: 16 }}>
            <button onClick={() => setShowAllergyPicker(true)}
              style={{ ...pill, display: 'inline-flex', alignItems: 'center', gap: 8,
                background: activeAllergens.length ? '#fef2f2' : '#fff',
                color: activeAllergens.length ? '#dc2626' : '#0f172a',
                borderColor: activeAllergens.length ? '#fca5a5' : '#cbd5e1' }}>
              <Icon name="warn" size={16} />
              {activeAllergens.length ? `${activeAllergens.length} allergy filter${activeAllergens.length === 1 ? '' : 's'}` : 'Allergies'}
            </button>
            {activeAllergens.length > 0 && (
              <div style={{ marginTop: 8, fontSize: 12.5, color: '#b45309', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 10, padding: '8px 12px', lineHeight: 1.5 }}>
                Items containing <b>{activeAllergens.join(', ')}</b> are marked on the menu. Always confirm with us for a severe allergy.
              </div>
            )}
          </div>
        )}

        {/* Menu */}
        {topCats.length === 0 && <div style={{ color: '#64748b' }}>No catering menu items yet.</div>}
        {topCats.map((cat) => {
          const ci = itemsForCat(cat.id);
          if (!ci.length) return null;
          return (
            <section key={cat.id} id={`cat-${cat.id}`} style={{ marginBottom: 'clamp(30px,5cqw,48px)', scrollMarginTop: 58 }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 16 }}>
                <h2 style={{ fontFamily: DISPLAY_FONT, fontWeight: 700, fontSize: 'clamp(20px,4.4cqw,28px)', margin: 0, letterSpacing: '-.02em', color: 'var(--ink)' }}>{tCategoryLabel(cat) || cat.name}</h2>
                <span style={{ height: 1, flex: 1, background: 'var(--line)' }} />
                <span style={{ fontSize: 14, color: 'var(--muted)', fontWeight: 600 }}>{ci.length} item{ci.length === 1 ? '' : 's'}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(min(47%, 280px), 1fr))', gap: 12 }}>
                {ci.map((item) => {
                  const sold = is86(item.id);
                  const lim = limitFor(item.id);
                  const limText = [lim.min ? `min ${lim.min}` : '', lim.max ? `max ${lim.max}` : ''].filter(Boolean).join(' · ');
                  const unsafe = unsafeFor(item);
                  return (
                    <button key={item.id} disabled={sold} onClick={() => setOpenItem(item)} style={{ textAlign: 'left', background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', fontFamily: 'inherit', color: 'var(--ink)', fontSize: 15, cursor: sold ? 'default' : 'pointer', opacity: sold ? 0.55 : (unsafe.length ? 0.7 : 1) }}>
                      {item.image && <div style={{ width: '100%', height: 150, backgroundImage: `url(${item.image})`, backgroundSize: 'cover', backgroundPosition: 'center', filter: sold ? 'grayscale(1)' : 'none' }} />}
                      <div style={{ padding: 14 }}>
                        {/* 5.12.201 (Peter): a button sets its own small text, so every size here is set. */}
                        <div style={{ fontWeight: 700, fontSize: 18, lineHeight: 1.3 }}>{tItemName(item) || item.name}</div>
                        {tItemDescription(item) && <div style={{ fontSize: 15, lineHeight: 1.45, color: '#64748b', marginTop: 4, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{tItemDescription(item)}</div>}
                        {/* v5.11.108: the shared allergen chip row; the ones the guest asked to avoid stand out. */}
                        <AllergenChips ids={[...itemAllergenIds(item), ...unsafe]} size="card" active={unsafe} palette={allergenPaletteFromTheme(theme)} style={{ marginTop: 6 }} />
                        <div style={{ marginTop: 10, fontSize: 17, fontWeight: 800, color: theme.brand }}>{sold ? 'Sold out' : money(cardPrice(item), cur)}{!sold && limText && <span style={{ fontSize: 13.5, fontWeight: 600, color: '#94a3b8', marginLeft: 8 }}>{limText}</span>}{!sold && showKcal && item.kcal != null && <span style={{ fontSize: 13.5, fontWeight: 600, color: '#94a3b8', marginLeft: 8 }}>{kcalWords(item.kcal, null, cur)}</span>}</div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>

      {/* Basket bar */}
      {cart.length > 0 && (
        <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0, background: '#fff', borderTop: '1px solid #e2e8f0', padding: '12px 0' }}>
          <div style={{ ...center, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <button onClick={() => setShowCart(true)} style={{ ...pill }}>{venueText('View [[basket]]', cur)} ({basketCount(cart)}) · {money(subtotal, cur)}</button>
            <button onClick={goCheckout} style={{ ...btnPrimary(theme), opacity: canCheckout ? 1 : 0.85 }}>
              {belowMin ? `Min ${money(minOrder, cur)}` : dateProblem ? 'Set event details' : 'Proceed to checkout'}
            </button>
          </div>
        </div>
      )}

      {openItem && combosReady && comboHasSteps(openItem) && (
        <OnlineComboSheet key={comboEdit || openItem.id} item={openItem} theme={theme} rows={items} priceFor={priceFor} screen="catering"
          orderType={fulfilment || 'collection'} fulfilment={fulfilment}
          eightySixIds={[...eightySix, ...Object.keys(cfg?.item_limits || {}).filter((id) => limitFor(id).max === 0)]}
          stockLevels={stockLevels} basket={comboEdit ? cart.filter((l) => l.comboId !== comboEdit) : cart}
          instGroupDefs={instGroupDefs} avoidAllergens={activeAllergens} showCalories={showKcal}
          initialPicks={comboEdit ? comboPicksInBasket(cart, comboEdit) : null}
          addLabel={comboEdit ? 'Save changes' : venueText('Add to [[basket]]', cur)}
          noPrice={(row) => refusesNoPriceLine(row, priceChannel, menuIdOf(row), priceFor(row))}
          onClose={() => { setOpenItem(null); setComboEdit(null); }}
          onAdd={(picks) => addCombo(openItem, picks)} />
      )}
      {openItem && !(combosReady && comboHasSteps(openItem)) && (
        <OnlineItemSheet item={openItem} theme={theme} allItems={items} instGroupDefs={instGroupDefs} eightySixIds={eightySix} fulfilment={fulfilment} screen="catering"
          avoidAllergens={activeAllergens} showCalories={showKcal}
          stockLevels={stockLevels} cart={cart} priceFor={priceFor}
          onClose={() => setOpenItem(null)} onAdd={(it, mods, qty, notes) => { addToCart(it, mods, qty, notes); setOpenItem(null); }} />
      )}
      {showCart && (
        <OnlineCart cart={cart} theme={theme} orderType={fulfilment || 'collection'} taxRates={taxRates} taxCtx={taxCtx}
          onClose={() => setShowCart(false)} onRemove={(uid) => setCart((c) => removeBasketLine(c, uid))}
          onEditCombo={(comboId) => {
            const parent = cart.find((l) => l.comboId === comboId && l.comboRole === 'parent');
            const row = parent ? items.find((r) => r.id === parent.itemId) : null;
            if (!row || !comboHasSteps(row)) { alert('This one cannot be changed any more. Remove it and add it again.'); return; }
            setShowCart(false); setComboEdit(comboId); setOpenItem(row);
          }}
          onUpdateQty={(uid, q) => setCart((c) => c.map((l) => (l.uid === uid ? { ...l, qty: Math.max(1, q) } : l)))}
          onCheckout={goCheckout} />
      )}
      {showAllergyPicker && (
        <AllergyPicker theme={theme} all={knownAllergens} active={activeAllergens}
          onClose={() => setShowAllergyPicker(false)}
          onSave={(next) => { setActiveAllergens(next); setShowAllergyPicker(false); }} />
      )}
    </div>
  );
}

// Compact allergen picker: MARK items containing any picked allergen (v5.11.81, the kiosk's rule).
function AllergyPicker({ theme, all, active, onClose, onSave }) {
  const [sel, setSel] = useState(active || []);
  const toggle = (a) => setSel((s) => (s.includes(a) ? s.filter((x) => x !== a) : [...s, a]));
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,.45)', zIndex: 50, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: '#fff', width: 'min(560px,100%)', borderRadius: '18px 18px 0 0', padding: 20, maxHeight: '80vh', overflowY: 'auto' }}>
        <div style={{ fontFamily: DISPLAY_FONT, fontWeight: 700, fontSize: 20 }}>Allergies</div>
        <div style={{ fontSize: 13, color: '#64748b', marginTop: 6, lineHeight: 1.5 }}>
          We’ll mark items containing anything you pick. <b>Always confirm with us</b> for a severe allergy — cross-contamination is possible.
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 16 }}>
          {all.length === 0 && <div style={{ fontSize: 13, color: '#94a3b8' }}>No allergen tags on this menu yet.</div>}
          {all.map((a) => {
            const on = sel.includes(a);
            return (
              <button key={a} onClick={() => toggle(a)} style={{ padding: '9px 14px', borderRadius: 99, cursor: 'pointer', fontSize: 13.5, fontWeight: 700, fontFamily: 'inherit', textTransform: 'capitalize',
                background: on ? '#fef2f2' : '#fff', color: on ? '#dc2626' : '#334155', border: `1.5px solid ${on ? '#fca5a5' : '#e2e8f0'}` }}>
                {on ? '✓ ' : ''}{a}
              </button>
            );
          })}
        </div>
        <div style={{ display: 'flex', gap: 10, marginTop: 20 }}>
          {sel.length > 0 && <button onClick={() => setSel([])} style={{ ...pill, flex: 1 }}>Clear</button>}
          <button onClick={() => onSave(sel)} style={{ ...btnPrimary(theme), flex: 2 }}>{sel.length ? `Mark ${sel.length} allergen${sel.length === 1 ? '' : 's'}` : 'Done'}</button>
        </div>
      </div>
    </div>
  );
}

const lbl = { display: 'block', fontSize: 12, fontWeight: 700, color: '#475569', marginBottom: 5 };
const inp = { width: '100%', boxSizing: 'border-box', border: '1px solid #cbd5e1', borderRadius: 10, padding: '9px 12px', fontSize: 14, fontFamily: 'inherit' };
const pill = { padding: '9px 14px', borderRadius: 99, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer', fontSize: 13.5, fontWeight: 700, fontFamily: 'inherit', color: '#0f172a' };
const btnPrimary = (theme) => ({ padding: '11px 20px', borderRadius: 10, border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 800, fontFamily: 'inherit', background: theme.brand, color: '#fff' });
