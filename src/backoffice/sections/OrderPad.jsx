/**
 * OrderPad — fluid purchasing (Purchasing → Order pad). Slice 7+ / v2.
 * A product-list "checkout": see every item with on-hand, average daily use and a
 * forecast-based suggested order qty; fill from the forecast in one click; the
 * basket groups by supplier and "Create orders" splits it into one PO per supplier.
 *
 * v2 suggestion logic:
 *   • Cover is per-supplier: if the supplier has delivery days set, we cover up to
 *     the *second* upcoming delivery (so what arrives at the next delivery lasts
 *     until the one after). Suppliers with no schedule use the default-cover slider.
 *   • Safety days add a buffer on top of the cover for every line.
 *   • Each item orders from its preferred supplier, but you can switch the supplier
 *     per line when an item has more than one.
 *   • Usage rate comes from the stock_usage_rates RPC (server-side aggregate),
 *     falling back to a client aggregate when the RPC isn't deployed.
 *
 * Suggested packs = avg daily use × (cover + safety) − on hand − on order, rounded
 * up to whole packs; falls back to topping up to par when there's no sales history.
 *
 * v5.11.64: the rules live in src/lib/stock/purchasingRules.js (pure, tested). A pack is
 * pack_qty × inner_qty like everywhere else, delivery days written as numbers are read, each
 * order is born with its expected delivery date, the On hand cell shows what is already on
 * order (so a suggested 0 explains itself), and the toast speaks plain English.
 *
 * v5.11.96 (multi site stock Drop 3, contract 3.2): the expected date and the cover follow the one
 * delivery rule (nextDelivery, coverFromRules), so an order placed after the order by time is dated for
 * the next delivery. The pad has the order pad context (rules, exceptions, budget, saved lists, standing
 * orders, approval limits), the next delivery line, the budget bar, forecast use and the par for the
 * delivery day, the basket rules under each supplier, Saved lists and Repeat, and Send goes through the
 * database's submit (approval, kitchen or email).
 *
 * 5.12.318 (Peter, 16 Dec 2026: every function for every company, one site too): ONE pad. Until now a one
 * site company ran its own half of this file, without the context, lists, standing orders or approvals.
 * That half is gone. What it had that the company pad did not is on the pad for everyone: the busiest
 * days under the use, how many days each suggestion covers, the pars by day when a supplier has no
 * delivery days, and the supplier's own minimum when the context cannot be read. `many` (2 or more sites) only
 * picks words that name a site, and the Which site card with Order for many sites.
 */

import { useState, useEffect, useMemo, useCallback } from 'react';
import { useStore } from '../../store';
import { getActiveLocationSync, getLocationId, supabase, isMock } from '../../lib/supabase';
import { getLocationConfig, buildScheduleCtx } from '../../lib/locationTime';
import { useSiteMoney } from './stock/useSiteCurrency';
import { stockTaxWords } from '../../lib/stock/stockRegion';
import { displayInUnits } from '../../lib/stock/uom';
import { fetchInventoryItems, fetchSuppliers, fetchUsageRates, fetchUsageByWeekday } from '../../lib/stock/data';
import { fetchParLevels } from '../../lib/stock/counts';
import { fetchPurchaseOrders, createOrdersFromBasket, setPOStatus, fnErrorText } from '../../lib/stock/purchasing';
import { pickSupplierProduct } from '../../lib/stock/costing';
import { outstandingOnOrder } from '../../lib/stock/onOrder';
import { coverFromRules, nextDelivery, rulesFromDeliveryDays, daysAfter, normDeliveryDays, packContent, packContentInBase, suggestPacks, oneSiteParExtras, createOrdersToast, DAY_LABEL } from '../../lib/stock/purchasingRules';
import { basketRules, padSupplierOf, padNext, parForDay, basketFromLines, linesOfBasket, lastOrderTo, scaleOverDays, moneyWords } from '../../lib/stock/purchasingRules';
import { historyFromRows, suggestForecast, baselineFor } from '../../../supabase/functions/_shared/salesForecast.js';
import { aiSuggestions } from '../../../supabase/functions/_shared/oneForecast.js';
import { needByItem } from '../../lib/stock/forecastPlan'; // v5.12.295: the forecast need through the recipes, every company
import { PAD_WORDS, ONE_SITE_WORDS, HEADERS_MULTI_OF, standingPillWords, submitToast, atWords, oneSiteApprovalWords, oneSiteSaid } from '../../lib/stock/purchasingWords';
import { Pill, Notice, Modal, Btn, uiSv as ui } from './stock/stockUi';
import OrderPadWhichSite from './purchasing/OrderPadWhichSite';
import OrderPadHeaderLine from './purchasing/OrderPadHeaderLine';
import BudgetBar from './purchasing/BudgetBar'; // 14 Dec 2026: every company (a one site company sets its budget on Budgets too)
import BasketRulesLine from './purchasing/BasketRulesLine';
import SavedListsMenu from './purchasing/SavedListsMenu';
import OrderManySites from './purchasing/OrderManySites';
import { PageHeader, PrimaryBtn, SearchField, Chips } from './reports/reportKit';
import { useStockScope } from '../StockScope';
import { stockApi } from '../../lib/stock/stockApi';
import { pausedMap, pauseWords, pausedLineWords } from '../../lib/stock/pauseRules';
import { Icon } from '../../components/ServOSIcons';
import { activeText } from '../../lib/venueWords.js';   // 5.12.314: UK and US words

const USAGE_DAYS = 28;
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
// NET (ex-VAT) pack price — the cost basis. fetchInventoryItems strips inc-VAT prices.
const spNet = (sp) => (sp && sp.netPackPrice != null) ? Number(sp.netPackPrice) : Number(sp?.packPrice || 0);
const field = { background: 'var(--bg2)', color: 'var(--t1)', border: '1px solid var(--bdr)', borderRadius: 8, padding: '7px 9px', fontSize:16, outline: 'none', fontFamily: 'inherit' };
// Borderless number input for the "Default cover / Safety" pill in the page header.
const bareNum = { border: 'none', background: 'transparent', color: 'var(--t1)', fontFamily: 'inherit', fontSize:17, fontWeight: 600, outline: 'none', textAlign: 'right', padding: 0 };
const ghostBtn = { padding: '9px 14px', borderRadius: 12, background: 'var(--bg1)', border: '1px solid var(--bdr2)', color: 'var(--t2)', fontFamily: 'inherit', fontSize:17, fontWeight: 600, cursor: 'pointer', flexShrink: 0 };
const numCell = { fontVariantNumeric: 'tabular-nums' };
const th = { padding: '11px 14px', borderBottom: '1px solid var(--bdr)', fontWeight: 600, color: 'var(--t3)', textAlign: 'left', fontSize:15, whiteSpace: 'nowrap' };
const td = { padding: '11px 14px', borderBottom: '1px solid var(--bdr)', verticalAlign: 'middle' };
// The forecast over the usual same weekday sales for the next 7 venue days (1 when unknown).
async function padScale(loc, ctx, tz) {
  const days = daysAfter(ctx?.now?.ymd || buildScheduleCtx(tz).ymd, 7);
  if (!days.length) return 1;
  // 5.12.322: the forecast of each day is the one every screen uses (forecast_days: saved, else AI); before that
  // SQL runs, worked out here as before
  const [h, w, f] = await Promise.all([stockApi.salesHistory(loc, 84), stockApi.forecastWeek(loc, days[0]), stockApi.forecastDays(loc, days[0], days[days.length - 1])]);
  if (h.error) return 1;
  const history = historyFromRows(h.data?.rows);
  const suggested = f.error ? suggestForecast(history, days) : aiSuggestions(f.data);
  const saved = Object.fromEntries((w.error ? [] : (w.data?.days || [])).filter((d) => d && d.amount != null).map((d) => [String(d.day).slice(0, 10), Number(d.amount)]));
  const forecast = Object.fromEntries(days.map((d) => [d, saved[d] ?? suggested[d]?.amount ?? 0]));
  const baseline = Object.fromEntries(days.map((d) => [d, baselineFor(history, d)]));
  return scaleOverDays(days, forecast, baseline);
}
// One supplier's basket at this site: its total, the basket rules and the standing lines due.
// minOf: the supplier's own minimum, for a basket when the context could not be read. many: 2 or more sites.
function MultiBasket({ basket, ctx, supName, spNet, itemName, symbol, minOf, many }) {
  const groups = Object.entries(basket);
  if (!groups.length) return null;
  return (
    <div style={{ width: '100%', display: 'grid', gap: 6 }}>
      {groups.map(([sid, ls]) => {
        const s = padSupplierOf(ctx, sid);
        const goods = ls.reduce((t, { r, n }) => t + n * spNet(r.sp), 0);
        const worked = basketRules({ goods, minOrder: s ? s.min_order_value : minOf(sid), maxOrder: s?.max_order_value, fee: s?.delivery_fee, feeWaivedOverMin: s?.fee_waived_over_min === true, approvalLimit: s?.approval_limit, symbol });
        // "No approval limit at this site" tells one site nothing: there the approval words only show with a limit
        const rules = !many && s?.approval_limit == null ? { ...worked, approval: null } : worked;
        const standing = (s?.standing || []).filter((x) => x && x.status !== 'skipped');
        return (
          <div key={sid} style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', fontSize:16 }}>
            <b>{supName(sid)}</b> <span style={{ fontVariantNumeric: 'tabular-nums' }}>{moneyWords(goods, symbol)}</span>
            <BasketRulesLine rules={rules} />
            {standing.flatMap((so) => (so.lines || []).map((l) => <Pill key={`${so.standing_order_id}:${l.inventory_item_id}`} tone="blue">{itemName(l.inventory_item_id)}: {standingPillWords(l.qty_packs)}</Pill>))}
          </div>
        );
      })}
    </div>
  );
}

// Cover days walk the schedule from the VENUE's "today" (v5.7.24): see purchasingRules.js.

// v5.11.89 (multi site stock Drop 1, map 4.3): nothing is paused until the read says so.
const NO_PAUSES = new Map();

// v5.11.89: siteId is the picker's site (always the signed in venue for a one site company). The pad reads
// which items are paused at that site today (stock_paused_items): a paused line is grey with its words, never
// suggested, and Send refuses it.
export default function OrderPad({ siteId = null, orgCtx = null } = {}) {
  const sc = useStockScope();
  const [many, setMany] = useState(false);
  if (sc.multi && !siteId) return (<>
    <OrderPadWhichSite sites={(sc.sites || []).filter((x) => x.kind !== 'central_kitchen' && !(sc.kitchens || []).includes(x.id))} onPick={(id) => sc.setChoice({ kind: 'site', id })} onMany={sc.canEditCompany('purchasing') ? () => setMany(true) : null} />
    {many && <OrderManySites orgCtx={orgCtx} onClose={() => setMany(false)} />}
  </>);
  return <OrderPadScreen key={siteId || 'home'} siteId={siteId} />;
}
function OrderPadScreen({ siteId = null } = {}) {
  const showToast = useStore(s => s.showToast);
  // 5.12.318: one pad for every company. many: 2 or more sites, only for the words that name a site.
  const { multi: many, siteName } = useStockScope();
  // 5.12.57: this site's money (its own currency, not the signed in venue's), in place of the import.
  const { money, symbol, code: siteCode } = useSiteMoney(siteId);
  const tw = stockTaxWords(siteCode); // 5.12.57: the site's tax words
  const [locId, setLocId] = useState(siteId || getActiveLocationSync());
  const [paused, setPaused] = useState(NO_PAUSES);         // site item id -> { everywhere, until }
  const [pauseUnknown, setPauseUnknown] = useState(false); // the read failed: orders wait
  const [items, setItems] = useState([]);
  const [suppliers, setSuppliers] = useState([]);
  const [pars, setPars] = useState({});
  const [usage, setUsage] = useState({});       // itemId -> avg daily base
  const [weekday, setWeekday] = useState(null); // itemId -> [sun..sat avg daily base]; null until the RPC is migrated
  const [onOrder, setOnOrder] = useState({});   // itemId -> base on order
  const [staleOrders, setStaleOrders] = useState([]);   // open orders long past due, left out of on order (v5.11.65)
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState(7);          // default cover for unscheduled suppliers
  const [safetyDays, setSafetyDays] = useState(1);
  const [qty, setQty] = useState({});           // itemId -> order packs
  const [supplierOverride, setSupplierOverride] = useState({}); // itemId -> supplierProductId
  const [supplierFilter, setSupplierFilter] = useState('all');
  const [needOnly, setNeedOnly] = useState(false);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  // v5.7.24 — suggestions key off the VENUE's "today" (project invariant);
  // null until resolved, and buildScheduleCtx(null) is the Europe/London default.
  const [venueTz, setVenueTz] = useState(null);
  const [planNeed, setPlanNeed] = useState({}); // v5.12.295: item id -> the forecast need per day from today (base units)
  const [ctx, setCtx] = useState(null); // stock_order_pad_context (one read: rules, pars by day, budget, lists, approvals)
  const [ctxError, setCtxError] = useState(null);
  const [fScale, setFScale] = useState(1); // forecast over the usual days
  const [recent, setRecent] = useState([]); // this site's recent orders, for Repeat
  const [listName, setListName] = useState(null); // the Save as a list box
  const [arrives, setArrives] = useState({}); // 5.12.174: company supplier id -> its Delivery time words
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setNowMs(Date.now()), 30000); return () => clearInterval(t); }, []);

  const reload = useCallback(async () => {
    const loc = locId || getActiveLocationSync() || await getLocationId().catch(() => null);
    if (loc && loc !== locId) setLocId(loc);
    getLocationConfig(loc).then(c => setVenueTz(c?.timezone || null)).catch(() => {});
    const [{ data: its }, { data: sup }, { data: par }, { data: rate, error: rateErr }, { data: pos }, { data: wk, error: wkErr }] = await Promise.all([
      fetchInventoryItems(loc), fetchSuppliers(loc), fetchParLevels(loc), fetchUsageRates(USAGE_DAYS, loc), fetchPurchaseOrders(loc), fetchUsageByWeekday(8, loc),
    ]);
    // v5.11.79: usage is read in pages; a page that fails gives no usage rather than part of it, so say so.
    if (rateErr || wkErr) showToast?.('Usage could not be read in full, so suggested quantities may be low. Reload to try again.', 'error');
    // v5.11.65: on order = SENT and PARTIAL only (a draft was never sent), each line converted to
    // the item's base unit as receiving does, and an order more than a week past its date left
    // out and named: a July order that will never arrive stopped its items being suggested again.
    const cfg = await getLocationConfig(loc).catch(() => null);
    // v5.12.295: what the sales forecast needs of each item for the next 14 days, through the recipes.
    // A database without it, or a failed read, leaves the pad on past use exactly as before.
    stockApi.forecastPlan(loc, null, 14).then((fp) => setPlanNeed(fp.error ? {} : needByItem(fp.data))).catch(() => setPlanNeed({}));
    const byId = Object.fromEntries((its || []).map(i => [i.id, i]));
    const { byItem: oo, stale } = outstandingOnOrder(pos, byId, { todayYmd: buildScheduleCtx(cfg?.timezone).ymd });
    // v5.11.89 (Drop 1): what is paused at this site today (a database before Drop 1 has no pause, so
    // nothing is paused); a failed read holds the orders back.
    if (loc && !isMock) {
      const pr = await stockApi.pausedItems(loc);
      setPaused(pr.error ? NO_PAUSES : pausedMap(pr.data?.rows));
      setPauseUnknown(!!pr.error && !pr.needsUpdate);
      const cx = await stockApi.orderPadContext(loc);
      setCtx(cx.error ? null : (cx.data || null)); setCtxError(cx.error && !cx.needsUpdate ? cx.error : null);
      setFScale(cx.error ? 1 : await padScale(loc, cx.data, cfg?.timezone));
      setRecent(pos || []);
    }
    // 5.12.174: each supplier's Delivery time is on its company row; a failed read shows no time
    { const refs = [...new Set((sup || []).map((x) => x.companyRef).filter(Boolean))]; if (refs.length) supabase.from('stock_co_suppliers').select('id, delivery_time').in('id', refs).then(({ data, error }) => { if (!error) setArrives(Object.fromEntries((data || []).filter((r) => r.delivery_time).map((r) => [r.id, r.delivery_time]))); }).catch(() => {}); }
    setItems(its || []); setSuppliers(sup || []); setPars(par || {}); setUsage(rate || {}); setWeekday(wk); setOnOrder(oo); setStaleOrders(stale); setLoading(false);
  }, [locId, showToast]);
  useEffect(() => { reload(); /* eslint-disable-next-line */ }, []);

  const supById = useMemo(() => { const m = {}; suppliers.forEach(s => { m[s.id] = s; }); return m; }, [suppliers]);
  const supName = useCallback((id) => supById[id]?.name || '—', [supById]);
  const ctxItems = useMemo(() => new Map((ctx?.items || []).map((x) => [x.inventory_item_id, x])), [ctx]);
  // A supplier's next delivery: its order rules and exceptions, else (no rules read) its delivery days and
  // order by time alone.
  const daysRules = useCallback((sid) => rulesFromDeliveryDays(supById[sid]?.deliveryDays, supById[sid]?.cutoffTime), [supById]);
  const ctxRules = useCallback((sid) => { const sup = padSupplierOf(ctx, sid); return sup && Array.isArray(sup.rules) && sup.rules.length ? { rules: sup.rules, exceptions: sup.exceptions || [] } : {}; }, [ctx]);
  const nextOf = useCallback((sid) => { const now = buildScheduleCtx(venueTz); const tz = ctx?.tz || venueTz; const sup = padSupplierOf(ctx, sid); return padNext(sup, now, tz) || (sup?.rules?.length ? null : nextDelivery({ rules: daysRules(sid), nowVenue: now, tz })); }, [ctx, venueTz, daysRules]);
  // The par by day and the days of cover of an item, for the day its next delivery lands (v5.12.299: tomorrow
  // when the supplier has no delivery days, the pad's own expected date), and the forecast over the usual days.
  const parSug = useCallback((it, sp) => { if (!sp) return {}; const nx = nextOf(sp.supplierId); return { forecastScale: fScale, ...oneSiteParExtras(ctxItems.get(it.id), { deliveryDow: nx?.deliveryDow ?? null, todayDow: buildScheduleCtx(venueTz).isoDay % 7 }) }; }, [ctxItems, nextOf, fScale, venueTz]);

  // v5.5.925 — you don't ORDER a made-here item, you MAKE it. A burger patty in a
  // supplier ordering list was the production model leaking into purchasing; its
  // ingredients (the minced beef) are what belongs here, and they already are.
  const rows = useMemo(() => {
    const todayDow = buildScheduleCtx(venueTz).isoDay % 7; // venue JS dow (0=Sun)
    return (items || []).filter(i => !i.archivedAt && i.kind !== 'MADE').map(it => {
    const allSps = it.supplierProducts || [];
    const overrideId = supplierOverride[it.id];
    // ONE rule for "which pack": preferred star, then the item's default supplier, then cheapest.
    const sp = (overrideId && allSps.find(s => s.id === overrideId)) || pickSupplierProduct(it);
    // A pack is pack_qty x inner_qty, the same convention as costing and receiving. Reading
    // inner_qty alone called a case of 6 x 2 l "2 l" and ordered six times the cases needed.
    // v5.11.65: read in the ITEM's base unit, because the need below is in base units. A pack of
    // 1 x 2.5 kg on an item counted in grams is 2500, else a 3 kg need asked for 1200 packs.
    // Falls back to the pack's own figure when the units cannot be joined.
    const perPack = sp ? (packContentInBase(sp, it.baseUnit, it.conversions || []) ?? packContent(sp)) : null;
    const onHand = Number(it.onHand) || 0;
    const avgDaily = usage[it.id] || 0;
    const par = pars[it.id]?.parLevel ?? null;
    const oo = onOrder[it.id] || 0;
    const sched = sp ? coverFromRules({ rules: daysRules(sp.supplierId), nowVenue: buildScheduleCtx(venueTz), ...ctxRules(sp.supplierId) }) : null;
    const coverDays = sched != null ? sched : days;
    // v5.5.926 — WALK THE ACTUAL DAYS, don't multiply a flat average. A venue selling
    // 12 on Fridays and 3 on Tuesdays was told "6.4/day": over-ordered for Monday,
    // under-ordered for the weekend. When the weekday profile exists we sum expected
    // usage for each real calendar day this order has to cover, starting tomorrow.
    // No profile (RPC not migrated / brand-new item) -> the flat average, as before.
    const prof = weekday?.[it.id];
    // v5.11.89 (Drop 1): an item paused here today is never suggested: nothing is worked out for it.
    const pz = paused.get(it.id) || null;
    const sug = pz
      ? { needBase: 0, suggestedPacks: 0, covered: false, effCover: (Number(coverDays) || 0) + (Number(safetyDays) || 0), hasShape: false }
      : suggestPacks({ onHand, onOrder: oo, avgDaily, profile: prof, todayDow, coverDays, safetyDays, par, perPack: sp ? perPack : null, needByDay: planNeed[it.id] || null, ...parSug(it, sp) });
    // fc: the suggestion came from the sales forecast; then Use a day is the forecast's, never past use x a scale
    const fc = !!sug.fromForecast;
    return { it, allSps, sp, perPack, onHand, fc, expected: sug.expectedBase || 0, avgDaily: fc ? sug.forecastPerDay : avgDaily, prof: fc ? null : sug.hasShape ? prof : null, par, oo, sched, coverDays, effCover: sug.effCover, needBase: sug.needBase, suggestedPacks: sug.suggestedPacks, covered: sug.covered, paused: pz };
  }); }, [items, usage, weekday, pars, onOrder, days, safetyDays, supplierOverride, venueTz, paused, daysRules, ctxRules, parSug, planNeed]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return rows.filter(r => {
      if (supplierFilter !== 'all') { if ((r.sp?.supplierId || 'none') !== supplierFilter) return false; }
      if (needOnly && !(r.suggestedPacks > 0)) return false;
      if (q && !r.it.name.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [rows, supplierFilter, needOnly, search]);

  const noSupplier = rows.filter(r => !r.sp).length;
  // Fill writes the forecast into every line that has a supplier; a line with nothing to
  // order is cleared, not left at a stale number. When NOTHING needs ordering the pad says
  // so: a screen full of zeros read as "the button does nothing" when the truth was that
  // everything needed was already on hand or on order.
  const fillSuggested = () => {
    const next = { ...qty };
    let filled = 0, coveredByOrders = 0;
    filtered.forEach(r => {
      if (!r.sp) return;
      if (r.suggestedPacks > 0) { next[r.it.id] = r.suggestedPacks; filled++; }
      else { delete next[r.it.id]; if (r.covered && r.oo > 0) coveredByOrders++; }
    });
    setQty(next);
    if (!filled) {
      showToast?.(coveredByOrders
        ? `Nothing to order: what you need for the cover period is on hand or already on open orders (${coveredByOrders} item${coveredByOrders === 1 ? '' : 's'} on order). See Orders.`
        : 'Nothing to order: stock on hand covers the period for every item shown.', 'info');
    }
  };
  const clearAll = () => setQty({});

  // basket grouped by supplier
  const basket = useMemo(() => {
    const groups = {};
    rows.forEach(r => { const n = Number(qty[r.it.id]) || 0; if (!r.sp || n <= 0) return; (groups[r.sp.supplierId] ??= []).push({ r, n }); });
    return groups;
  }, [rows, qty]);
  const basketTotal = useMemo(() => Object.values(basket).flat().reduce((s, { r, n }) => s + n * spNet(r.sp), 0), [basket]);
  const basketVat = useMemo(() => Object.values(basket).flat().reduce((s, { r, n }) => s + n * spNet(r.sp) * Number(r.sp.vatRate || 0), 0), [basket]);
  // with one site a pause everywhere is a pause: 'Paused until 3 Nov'
  const pauseHere = (p) => (many ? p : { ...p, everywhere: false });
  const basketCount = Object.values(basket).flat().length;
  const supplierCount = Object.keys(basket).length;
  const HEADERS = HEADERS_MULTI_OF(supplierFilter !== 'all' ? nextOf(supplierFilter)?.deliveryDow ?? null : null, symbol, tw.exTax);
  // The line under the title: next delivery, order by, and (5.12.174) the Delivery time
  const arrivesOf = useCallback((sid) => arrives[supById[sid]?.companyRef] || null, [arrives, supById]);
  const headNext = useMemo(() => { const ids = supplierFilter !== 'all' ? [supplierFilter] : suppliers.filter((x) => !x.archivedAt).map((x) => x.id); const withNext = ids.map((sid) => ({ sid, nx: nextOf(sid) })).filter((x) => x.nx && x.nx.deliveryYmd).sort((a, b) => String(a.nx.orderByAt).localeCompare(String(b.nx.orderByAt))); if (withNext.length) return { ...withNext[0].nx, supplierName: supName(withNext[0].sid), arrives: arrivesOf(withNext[0].sid) }; return supplierFilter !== 'all' ? { noRules: true, supplierName: supName(supplierFilter), arrives: arrivesOf(supplierFilter) } : null; }, [supplierFilter, nextOf, supName, suppliers, arrivesOf]);
  const hasLimit = (ctx?.suppliers || []).some((x) => x && x.approval_limit != null);
  const parOf = (r) => { const x = ctxItems.get(r.it.id); const nx = r.sp ? nextOf(r.sp.supplierId) : null; const dp = parForDay(x?.par_by_weekday, nx?.deliveryDow ?? (buildScheduleCtx(venueTz).isoDay + 1) % 7); if (dp != null) return dp; if (Number(x?.cover_days) > 0 && r.avgDaily > 0) return r.avgDaily * (r.fc ? 1 : fScale) * Number(x.cover_days); return r.par; };
  const itemName = (id) => (items.find((i) => i.id === id)?.name || 'item');
  const fillFrom = (lines) => { const b = basketFromLines(lines, items); setQty((q) => ({ ...q, ...b.qty })); setSupplierOverride((o) => ({ ...o, ...b.override })); if (b.missing) showToast?.(`${b.missing} line${b.missing === 1 ? ' is' : 's are'} not on ${many ? "this site's" : 'your'} pad and were left out.`, 'info'); };
  const repeatLast = () => { const o = lastOrderTo(recent, supplierFilter); if (!o) { showToast?.(`No earlier order to ${supName(supplierFilter)}${many ? ' here' : ''}.`, 'info'); return; } fillFrom(o.lines); };
  const basketLines = () => Object.values(basket).flat().map(({ r, n }) => ({ inventoryItemId: r.it.id, supplierProductId: r.sp.id, qtyPacks: n }));
  const saveList = async () => { const name = String(listName || '').trim(); if (!name) { showToast?.('Give the list a name.', 'error'); return; } const res = await stockApi.saveOrderList({ location_id: locId, name, supplier_id: supplierFilter !== 'all' ? supplierFilter : null, lines: linesOfBasket(basketLines()) }); if (res.error) { showToast?.(res.error.message, 'error'); return; } setListName(null); showToast?.(`Saved the list ${name}.`, 'success'); await reload(); };
  // Send: make the drafts, then the database decides (approval, kitchen or email). CREATE MEANS SEND
  // (v5.5.922): one press, each supplier's order is emailed to them and lands in Orders as awaiting delivery.
  // unit_price is NET; the line mirrors the supplier pack (pack_qty x inner_qty) so the supplier reads
  // "6 x 2 l" and receiving books the right base quantity.
  const sendOrders = async () => {
    const groups = Object.entries(basket);
    for (const [sid, ls] of groups) { const sup = padSupplierOf(ctx, sid); const goods = ls.reduce((t, { r, n }) => t + n * spNet(r.sp), 0); if (basketRules({ goods, maxOrder: sup?.max_order_value, symbol }).overMax) { showToast?.(`Over the maximum ${moneyWords(sup.max_order_value, symbol)} for ${supName(sid)}. ${many ? 'Split the order or ask head office.' : 'Split the order, or change the maximum on the supplier.'}`, 'error'); return; } }
    const kp = ctx?.kitchen_prices || {};
    const lines = groups.flatMap(([, ls]) => ls).map(({ r, n }) => ({ supplierId: r.sp.supplierId, supplierProductId: r.sp.id, inventoryItemId: r.it.id, description: r.it.name, qtyPacks: n, packQty: Number(r.sp.packQty) || 1, innerQty: Number(r.sp.innerQty) || 1, innerUnit: r.sp.innerUnit || r.it.baseUnit, unitPrice: kp[r.sp.id] != null ? Number(kp[r.sp.id]) : spNet(r.sp), purchaseTaxRateId: r.sp.purchaseTaxRateId || r.it.purchaseTaxRateId || null }));
    if (!lines.length) { showToast?.('Add some quantities first', 'error'); return; }
    setBusy(true);
    const tomorrow = daysAfter(buildScheduleCtx(venueTz).ymd, 1)[0];
    const expectedDateBySupplier = Object.fromEntries(groups.map(([sid]) => [sid, nextOf(sid)?.deliveryYmd || nextDelivery({ rules: daysRules(sid), nowVenue: buildScheduleCtx(venueTz) })?.deliveryYmd || tomorrow]));
    const { data, error } = await createOrdersFromBasket(lines, 'DRAFT', locId, { expectedDateBySupplier });
    if (error) { setBusy(false); showToast?.(error.message, 'error'); return; }
    let sent = 0, approvals = 0, internal = 0, held = null; const failed = [];
    const poIds = data.poIds || [], supplierIds = data.supplierIds || [];
    for (let i = 0; i < poIds.length; i++) {
      const sub = await stockApi.submitOrder(poIds[i]);
      if (sub.error && !sub.needsUpdate) { failed.push({ supplier: supName(supplierIds[i]), reason: many ? sub.error.message : oneSiteSaid(sub.error.message), draft: true }); continue; }
      if (sub.data?.needs_approval) { approvals++; held = sub.data; continue; }
      if (sub.data?.internal) { internal++; continue; }
      const { data: res, error: sendErr } = await supabase.functions.invoke('po-send', { body: { po_id: poIds[i], location_id: locId } });
      if (!sendErr && res?.ok) sent++;
      else { failed.push({ supplier: supName(supplierIds[i]), reason: await fnErrorText(res, sendErr, 'the email could not be sent'), email: supById[supplierIds[i]]?.email || null }); await setPOStatus(poIds[i], 'SENT', locId); }
    }
    setBusy(false);
    const waitWords = many ? `${PAD_WORDS.sentForApprovalBold}${PAD_WORDS.sentForApproval}` : oneSiteApprovalWords({ approvers: held?.approvers, orderBy: atWords(held?.order_by_at, venueTz) });
    const unsent = failed.filter((f) => f.draft);
    if (unsent.length) showToast?.(`${submitToast({ sent, approvals, internal })} Not sent to ${unsent.map((f) => f.supplier).join(' and ')}: ${String(unsent[0].reason || '').replace(/\.\s*$/, '')}. The order is saved as a draft: open it in Orders.`, 'error');
    else if (failed.length) showToast?.(`${submitToast({ sent, approvals, internal })} ${createOrdersToast({ created: poIds.length, emailed: sent, failed, fallback: 'the email could not be sent' })}`, 'error');
    else if (approvals && !sent && !internal) showToast?.(waitWords, 'success');
    else if (sent && !approvals && !internal) showToast?.(many ? `${PAD_WORDS.orderSentBold}${PAD_WORDS.orderSent}` : `${sent === 1 ? PAD_WORDS.orderSentBold : `${sent} orders sent`}${sent === 1 ? ONE_SITE_WORDS.orderSent : ' to the suppliers, each with your account number and a CSV attached.'}`, 'success');
    else showToast?.(many ? submitToast({ sent, approvals, internal }) : `${submitToast({ sent, internal })} ${waitWords}`, 'success');
    setQty({}); await reload();
  };
  const createOrders = async () => {
    // v5.11.89 (Drop 1): a line of an item paused here today is refused, naming it.
    const pausedLines = Object.values(basket).flat().filter(({ r }) => r.paused);
    if (pausedLines.length) { showToast?.(pausedLines.map(({ r }) => pausedLineWords(r.it.name, pauseHere(r.paused), many ? siteName(locId) : '')).join(' '), 'error'); return; }
    if (pauseUnknown) { showToast?.('Could not check which items are paused here. Reload to try again.', 'error'); return; }
    return sendOrders();
  };

  if (loading) return <div style={{ padding: 26, color: 'var(--t3)' }}>Loading…</div>;

  return (
    <div style={{ height: '100%', minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', background: 'var(--bg)' }}>
      <div style={{ flexShrink: 0, padding: '28px 32px 14px' }}>
        <PageHeader
          title={many ? `Order pad · ${siteName(locId)}` : 'Order pad'}
          subtitle={activeText('Suggested quantities cover you to each supplier’s next delivery (plus a safety buffer). Fill from the forecast, tweak, and the [[basket]] splits into one order per supplier.')}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--bg1)', border: '1px solid var(--bdr2)', borderRadius: 12, padding: '7px 12px' }}>
            <span style={{ fontSize:15, color: 'var(--t4)' }} title="Used for suppliers with no delivery schedule set">Default cover</span>
            <input type="number" min="1" value={days} onChange={e => setDays(Number(e.target.value) || 1)} style={{ ...bareNum, width: 34 }} />
            <span style={{ fontSize:15, color: 'var(--t4)' }}>d</span>
            <span style={{ width: 1, height: 16, background: 'var(--bdr)' }} />
            <span style={{ fontSize:15, color: 'var(--t4)' }}>Safety</span>
            <input type="number" min="0" value={safetyDays} onChange={e => setSafetyDays(Number(e.target.value) || 0)} style={{ ...bareNum, width: 30 }} />
            <span style={{ fontSize:15, color: 'var(--t4)' }}>d</span>
          </div>
          <PrimaryBtn onClick={fillSuggested}>Fill from forecast</PrimaryBtn>
          <button onClick={clearAll} style={ghostBtn}>Clear</button>
        </PageHeader>
        <OrderPadHeaderLine next={headNext} nowMs={nowMs} />

        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <SearchField value={search} onChange={setSearch} placeholder="Search items…" width={220} />
          <Chips value={supplierFilter} onChange={setSupplierFilter}
            options={[{ id: 'all', label: 'All suppliers' }, ...suppliers.map(s => ({ id: s.id, label: s.name }))]} />
          <span style={{ width: 1, height: 20, background: 'var(--bdr)', flexShrink: 0 }} />
          <Chips value={needOnly ? 'need' : 'all'} onChange={v => setNeedOnly(v === 'need')}
            options={[{ id: 'all', label: 'All items' }, { id: 'need', label: 'Only what needs ordering' }]} />
          <span style={{ marginLeft: 'auto', fontSize:16, color: 'var(--t3)', ...numCell }}>{filtered.length} of {rows.length} items</span>
        </div>

        {noSupplier > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, padding: '8px 12px', borderRadius: 10, background: 'var(--red-d)', border: '1px solid var(--red-b)', fontSize:15, color: 'var(--red)' }}>
            <Icon name="warn" size={14} />
            <span>{noSupplier} item{noSupplier === 1 ? '' : 's'} have no supplier. Add one on the item’s Suppliers tab to order them.</span>
          </div>
        )}
        {staleOrders.length > 0 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, padding: '8px 12px', borderRadius: 10, background: 'color-mix(in srgb, var(--amber, #F5A623) 14%, transparent)', border: '1px solid var(--amber, #F5A623)', fontSize:15, color: 'var(--amber, #F5A623)' }}>
            <Icon name="warn" size={14} />
            <span>{staleOrders.length} open order{staleOrders.length === 1 ? '' : 's'} more than a week past due ({staleOrders.map(s => `${supName(s.supplierId)}${s.reference ? ` ${s.reference}` : ''}`).join(', ')}) {staleOrders.length === 1 ? 'is' : 'are'} not counted as on order. Receive or cancel {staleOrders.length === 1 ? 'it' : 'them'} in Orders.</span>
          </div>
        )}
        {ctxError && <div role="alert" style={{ ...ui.err, marginTop: 10 }}>{ctxError.message || String(ctxError)}</div>}
        <BudgetBar budget={ctx?.budget} basketTotal={basketTotal} symbol={symbol} />
        {hasLimit && <div style={{ marginTop: 10 }}><Notice tone="info">{many ? <><b>{PAD_WORDS.approvalsNoticeBold}</b>{PAD_WORDS.approvalsNotice}<b>{PAD_WORDS.approvalsNoticeSend}</b>{PAD_WORDS.approvalsNoticeEnd}</> : <><b>{ONE_SITE_WORDS.approvalsNoticeBold}</b>{ONE_SITE_WORDS.approvalsNotice}</>}</Notice></div>}
        {(ctx?.pending_approvals || []).length > 0 && <div style={{ marginTop: 10, fontSize:16, color: 'var(--t2)' }}><Pill tone="warn">Waiting approval</Pill> {ctx.pending_approvals.map((x) => x.reference || 'Order').join(', ')}</div>}
      </div>

      {/* 5.12.252: the whole page scrolls (Peter: the list was too small under the header), so the
          list gets the full height as you scroll; the sticky <thead> sticks to the page scroller.
          Was: Scroll pane. minHeight:0 keeps this the only scroller so the sticky <thead>
          and the pinned basket footer both survive. The surface card deliberately has
          NO overflow:hidden, that would kill both the sticky header and the per-row
          supplier <select>. */}
      <div style={{ flex: '1 0 auto', padding: '0 32px 22px' }}>
        <div style={{ background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 16 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize:16 }}>
            <thead><tr>{HEADERS.map((h, i) => (
              <th key={h} style={{
                ...th, textAlign: i >= 1 && i <= 5 ? 'right' : 'left',
                position: 'sticky', top: 0, zIndex: 2, background: 'var(--bg2)',
                // border-collapse drops borders on sticky cells — paint it as a shadow.
                boxShadow: 'inset 0 -1px 0 var(--bdr)',
                borderTopLeftRadius: i === 0 ? 15 : 0,
                borderTopRightRadius: i === HEADERS.length - 1 ? 15 : 0,
              }}>{h}</th>
            ))}</tr></thead>
            <tbody>
              {filtered.map((r, ri) => {
                // v5.11.65: the count unit (Keg, Case), as every other stock screen shows it; the raw item
                // carried `packaging` and `conversions`, names displayInUnits does not read, so this pad
                // alone fell back to litres and grams.
                const uom = { baseUnit: r.it.baseUnit, formats: r.it.packaging || [], itemConversions: r.it.conversions || [] };
                const oh = displayInUnits(r.onHand, uom);
                const use = displayInUnits(r.avgDaily, uom);
                const n = qty[r.it.id] ?? '';
                const low = r.par != null && r.onHand <= (pars[r.it.id]?.reorderPoint ?? -Infinity);
                const nextDel = r.sp ? normDeliveryDays(supById[r.sp.supplierId]?.deliveryDays) : [];
                // Last row drops its rule so it doesn't cut across the card's rounded base.
                const cell = ri === filtered.length - 1 ? { ...td, borderBottom: 'none' } : td;
                return (
                  <tr key={r.it.id} style={r.paused ? { color: 'var(--t4)' } : { color: 'var(--t1)' }}>
                    <td style={{ ...cell, fontWeight: 500 }}>{r.it.name}{low && <span style={{ color: 'var(--red)', fontSize:15, fontWeight: 700, marginLeft: 7, padding: '2px 6px', borderRadius: 6, background: 'var(--red-d)', border: '1px solid var(--red-b)' }}>low</span>}{r.paused && <div style={{ fontSize:15, fontWeight: 600, color: 'var(--amber, #F5A623)', marginTop: 3 }}>{pauseWords({ siteName: many ? siteName(locId) : '', everywhere: pauseHere(r.paused).everywhere, until: r.paused.until })}</div>}</td>
                    <td style={{ ...cell, ...numCell, textAlign: 'right' }}>
                      {oh.qty} <span style={{ color: 'var(--t4)' }}>{oh.label}</span>
                      {/* What is already on open orders. Without this a correct suggested 0 looked broken. */}
                      {r.oo > 0 && (() => { const o = displayInUnits(r.oo, uom); return (
                        <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 3, whiteSpace: 'nowrap' }} title="Outstanding on open orders (Orders screen)">+{r2(o.qty)} {o.label} on order</div>
                      ); })()}
                    </td>
                    <td style={{ ...cell, ...numCell, textAlign: 'right', color: 'var(--t3)' }}>
                      {r.avgDaily > 0 || r.prof ? `${r2(displayInUnits(r.avgDaily * (r.fc ? 1 : fScale), uom).qty)} ${use.label}` : ''}
                      {/* v5.5.934: only what matters: the busiest days, in words, at a readable size. Quiet
                          days are silence, not zeros. */}
                      {r.prof && (() => {
                        const DAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
                        const busy = r.prof.map((v, d) => ({ d, q: displayInUnits(v, uom).qty }))
                          .filter(x => x.q >= 0.5).sort((a, b) => b.q - a.q).slice(0, 3);
                        if (!busy.length) return null;
                        return <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 3, whiteSpace: 'nowrap' }}>
                          busiest {busy.map(x => `${DAY[x.d]} ${r2(x.q)}`).join(' · ')}
                        </div>;
                      })()}
                    </td>
                    <td style={{ ...cell, ...numCell, textAlign: 'right', color: 'var(--t3)', fontSize:15 }}>{(() => { const pv = parOf(r); if (pv == null) return ''; const d = displayInUnits(pv, uom); return `${r2(d.qty)} ${d.label}`; })()}</td>
                    <td style={{ ...cell, ...numCell, textAlign: 'right', fontWeight: r.suggestedPacks > 0 ? 700 : 400, color: r.suggestedPacks > 0 ? 'var(--acc)' : 'var(--t4)' }}>{r.sp ? r.suggestedPacks : '—'}{r.sp && r.fc && r.suggestedPacks > 0 && (() => { const nd = displayInUnits(r.expected, uom); return <div style={{ fontSize: 15, fontWeight: 400, color: 'var(--t3)', marginTop: 3, whiteSpace: 'nowrap' }} title="What the sales forecast needs over the days this order covers, through your recipes">needs {r2(nd.qty)} {nd.label} in {r.effCover}d</div>; })()}
                      {/* how far this order has to last: to the supplier's second delivery, or the default cover */}
                      {r.sp && !r.paused && !(r.fc && r.suggestedPacks > 0) && <div style={{ fontSize: 15, fontWeight: 400, color: 'var(--t4)', marginTop: 3, whiteSpace: 'nowrap' }} title={r.sched != null ? `Covers to the supplier’s second delivery (${nextDel.map(d => DAY_LABEL[d] || d).join('/')}) + ${safetyDays}d safety` : `No delivery schedule: default ${days}d + ${safetyDays}d safety`}>covers {r.effCover}d{r.sched != null ? <Icon name="truck" size={12} style={{ display: 'inline-block', verticalAlign: '-2px', marginLeft: 4 }} /> : ''}</div>}
                    </td>
                    <td style={{ ...cell, textAlign: 'right' }}>
                      {r.sp
                        ? <input type="number" min="0" value={n} onChange={e => setQty(q => ({ ...q, [r.it.id]: e.target.value }))} disabled={!!r.paused} placeholder="0" style={{ ...field, ...numCell, width: 64, textAlign: 'right' }} />
                        : <span style={{ fontSize:15, color: 'var(--red)' }}>no supplier</span>}
                    </td>
                    <td style={{ ...cell, color: 'var(--t3)' }}>
                      {!r.sp ? '—' : r.allSps.length > 1 ? (
                        <select value={r.sp.id} onChange={e => setSupplierOverride(o => ({ ...o, [r.it.id]: e.target.value }))} style={{ ...field, padding: '5px 7px', fontSize:15, maxWidth: 200 }}>
                          {r.allSps.map(s => <option key={s.id} value={s.id}>{supName(s.supplierId)} · {money(spNet(s))}{s.isPreferred ? ' ★' : ''}</option>)}
                        </select>
                      ) : `${supName(r.sp.supplierId)} · ${r.sp.packDescription || r.perPack + ' ' + (r.sp.innerUnit || r.it.baseUnit)}`}
                    </td>
                    <td style={{ ...cell, ...numCell, textAlign: 'right', fontWeight: 600 }}>{r.sp && Number(n) > 0 ? money(Number(n) * spNet(r.sp)) : ''}</td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr><td colSpan={HEADERS.length} style={{ ...td, borderBottom: 'none', textAlign: 'center', color: 'var(--t4)', padding: '44px 18px', fontSize:16 }}>No items match.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Basket bar — pinned: flexShrink:0 keeps it out of the scroll pane. */}
      <div style={{ flexShrink: 0, position: 'sticky', bottom: 0, zIndex: 3, borderTop: '1px solid var(--bdr)', background: 'var(--bg1)', padding: '13px 32px', display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ fontSize:16, color: basketCount === 0 ? 'var(--t3)' : 'var(--t1)' }}>
          {basketCount === 0 ? activeText('Nothing in the [[basket]] yet') : <><b>{basketCount}</b> line{basketCount === 1 ? '' : 's'} · <b>{supplierCount}</b> supplier{supplierCount === 1 ? '' : 's'} · <b style={numCell}>{money(basketTotal)}</b> <span style={{ color: 'var(--t3)' }}>{tw.exTax}{basketVat > 0.005 ? ` · ${tw.Tax} ${money(basketVat)} · pay ${money(basketTotal + basketVat)}` : ''}</span></>}
        </div>
        {supplierCount > 0 && <div style={{ fontSize:15, color: 'var(--t3)' }}>{Object.entries(basket).map(([sid, ls]) => `${supName(sid)} (${ls.length})`).join(' · ')}</div>}
        <MultiBasket basket={basket} ctx={ctx} supName={supName} spNet={spNet} itemName={itemName} symbol={symbol} minOf={(sid) => supById[sid]?.minOrderValue} many={many} />
        <span style={{ marginLeft: 'auto' }} />
        <SavedListsMenu lists={ctx?.lists || []} onPick={(l) => fillFrom(l.lines)} onSave={() => setListName('')} onRepeat={repeatLast} canSave={basketCount > 0} canRepeat={supplierFilter !== 'all'} />
        <Btn kind="primary" onClick={createOrders} disabled={busy || basketCount === 0} style={{ padding: '11px 22px', fontSize:17 }}>{busy ? 'Sending…' : !many && supplierCount > 1 ? `Send ${supplierCount} orders` : PAD_WORDS.sendOrder}</Btn>
      </div>
      {listName !== null && <Modal title={PAD_WORDS.saveAsList} onClose={() => setListName(null)} width={420} footer={<><Btn onClick={() => setListName(null)}>Cancel</Btn><Btn kind="primary" onClick={saveList}>Save list</Btn></>}><input autoFocus aria-label="List name" value={listName} onChange={(e) => setListName(e.target.value)} placeholder="Monday dry goods" style={ui.input} /></Modal>}
    </div>
  );
}
