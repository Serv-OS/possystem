/**
 * Inventory > Stock items for every company (multi site stock Drop 1, mockup scrItems; 5.12.318: one
 * site companies too, the owner's rule "all functions available across all companies").
 *
 *  - Company view (the picker on All sites or a group): one company list with a Sites column
 *    ('All 7', '5 of 7', 'Leeds', 'Local to Leeds'); click it to tick sites. List or Sites grid.
 *  - One site view (the picker on one site): what that site stocks, at its own price, cost and par.
 *
 * Pages of 100 from the server (stock_items_page, keyset), 'Show more' for the next page. Every
 * change goes through a save function (stockApi) and shows only after the database answers.
 *
 * ONE SITE COMPANY (`one`): the one site view of its one site. No site is named or asked for, no Sites
 * column, grid, "Not at" box, Copy a site or Add to sites; every other tool is here. A price is what it
 * pays, an archived item is one that is archived or no longer in use at its site.
 *
 * What the older one site list had and this one did not, now for every company with one site on screen:
 * the Bought or made and Area boxes, the Area of each item changed on its row (its stock moves with it),
 * the red dot on an item an area holds below zero. And for every view: a search that also finds an item by
 * its supplier's code or its category (oneSiteItem.searchMore).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../../store';
import { money } from '../../../../lib/currency';
import { getVenueClock, ymdInTz } from '../../../../lib/locationTime';
import { zoneOr } from '../../../../lib/venueDates';
import { stockApi } from '../../../../lib/stock/stockApi';
import { pauseWords } from '../../../../lib/stock/pauseRules';
import { packPrice, countPackOf } from '../../../../lib/stock/packPrice';
import {
  BLANK_FILTERS, ITEM_TYPES, MAX_ROWS, supplierWords, madeAskChunks, bulkOutcome, checklistGroups, exportFileName,
  exportRows, filtersActive, filtersToServer, isLow, itemsWords, jobIdsOf, linkAt, listColumns,
  onHandText, pageSites, priceInput, queuedWords, replaceRows, rowPause, runLimited, runningOut, siteList,
  sortSites, typeLabel, importFinishedToast, filterChips,
} from '../../../../lib/stock/itemListRules';
import { needsEveryRow, searchMore, siteFilterRows } from '../../../../lib/stock/oneSiteItem';
import { fetchSiteItemFacts, itemIdsBySupplierCode } from '../../../../lib/stock/siteItemReads';
import { areasReady, fetchAreas, fetchItemAreas, fetchAreaHoldings } from '../../../../lib/stock/areas';
import { areasBelowZero } from '../../../../lib/stock/areaRules';
import { KIND_CHOICES } from '../../../../lib/stock/itemPageRules';
import { toCsv, downloadCsv } from '../../reports/_csv';
import { useStockScope } from '../../../StockScope';
import NewSiteBanner from '../NewSiteBanner';
import {
  Btn, Pill, Segmented, MenuButton, PageHead, TableWrap, Th, Td, ShowMore, ErrorLine, EmptyLine,
  useConfirm, uiSv as ui,
} from '../stockUi';
import SitesGrid from './SitesGrid';
import SitesPopover from './SitesPopover';
import BulkBar from './BulkBar';
import AddToSitesModal from './AddToSitesModal';
import RemoveFromSitesModal from './RemoveFromSitesModal';
import RunOutModal from './RunOutModal';
import SetParModal from './SetParModal';
import ChangeCategoryModal from './ChangeCategoryModal';
import PauseModal from './PauseModal';
import ChangePricesModal from './ChangePricesModal';
import CategoriesModal from './CategoriesModal';
import AddItemModal from './AddItemModal';
import ImportModal from './ImportModal';
import ImportRunningStrip from './ImportRunningStrip';
import { useKeptImport } from './useKeptImport';
import CopySiteModal from './CopySiteModal';
import { activeWord } from '../../../../lib/venueWords.js';   // 5.12.314: UK and US words

const PAGE = 100;
const NO_FACTS = Object.freeze({ site: null, kinds: null, areas: {}, list: [], low: new Set() });

const linkBtn = { background: 'none', border: 'none', padding: 0, color: 'var(--t1)', fontWeight: 700, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', fontSize:17 };
const pickStyle = { ...ui.input, width: 'auto', minWidth: 132, padding: '7px 10px' };
const grey = { color: 'var(--t4)' };
const card = { ...ui.card, padding: '4px 16px' };

/** A loaded page with rows the server's own search left out put after it, once each. */
function withMore(p, extra) {
  const have = new Set(p.rows.map((r) => r.id));
  const add = extra.filter((r) => !have.has(r.id));
  return add.length ? { ...p, rows: [...p.rows, ...add], extra: new Set(add.map((r) => r.id)), total: p.total == null ? null : Number(p.total) + add.length } : p;
}

/** The company price of the main supplier, in the pack people use ('£1.38 a bottle'). */
function companyPrice(row) {
  const m = row?.main;
  if (!m) return '';
  const each = packPrice(m.unit_price, countPackOf(row), m.currency);
  if (each) return each;
  return m.pack_price != null ? `${money(m.pack_price, m.currency)} for ${m.pack_description || 'the pack'}` : '';
}

export default function CompanyItemList({ orgCtx, onOpen }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  const toast = useCallback((words, type = 'success') => { try { showToast?.(words, type); } catch { /* a toast never breaks a save */ } }, [showToast]);
  const [confirm, confirmDialog] = useConfirm();

  const orgId = sc.orgId;
  const one = !sc.multi;   // 5.12.318: a one site company: the same screen, in words for one site
  const oneId = sc.oneSite?.id || null;
  const oneName = oneId ? sc.siteName(oneId) : '';
  const editor = !!sc.canEditCompany('inventory');
  const sites = useMemo(() => sortSites(siteList(sc.scopeSites, sc.siteName)), [sc.scopeSites, sc.siteName]);
  const siteIds = useMemo(() => sites.map((s) => s.id), [sites]);
  const scope = useMemo(() => ({ sites, siteName: sc.siteName }), [sites, sc.siteName]);
  const groups = useMemo(() => checklistGroups(sc.groups, siteIds), [sc.groups, siteIds]);
  const allSites = useMemo(
    () => sortSites(siteList(sc.showClosed ? [...(sc.sites || []), ...(sc.closedSites || [])] : sc.sites, sc.siteName)),
    [sc.sites, sc.closedSites, sc.showClosed, sc.siteName],
  );
  // Add to sites offers every open site in reach whatever the picker shows (mockup addtosites): in the
  // one site view every listed item is already at that site, so the picker's scope alone adds nothing.
  const openSites = useMemo(() => sortSites(siteList(sc.sites, sc.siteName)), [sc.sites, sc.siteName]);
  const openGroups = useMemo(() => checklistGroups(sc.groups, openSites.map((s) => s.id)), [sc.groups, openSites]);
  const cur = (oneId ? sites.find((s) => s.id === oneId)?.currency : sites[0]?.currency) || undefined;

  const [mode, setMode] = useState('list');
  const [search, setSearch] = useState('');
  const [q, setQ] = useState('');
  const [filt, setFilt] = useState(BLANK_FILTERS);
  const [page, setPage] = useState({ key: null, rows: [], next: null, total: null, error: null });
  const [moreBusy, setMoreBusy] = useState(false);
  const [ticked, setTicked] = useState(() => new Set());
  const [modal, setModal] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [retry, setRetry] = useState(null);
  const [retryRows, setRetryRows] = useState([]);
  const [savingKey, setSavingKey] = useState(null);
  const [cats, setCats] = useState([]);
  const [catsTick, setCatsTick] = useState(0);
  const [sups, setSups] = useState([]);
  // v5.12.289: the items on screen a recipe makes. They read "Made in house" under Supplier.
  const [made, setMade] = useState(() => new Set());
  const madeAsked = useRef(new Set());
  // 5.12.318: what the rows of the one site on screen do not carry: bought or made there, its stock areas,
  // where each item lives, and the items an area holds below zero
  const [facts, setFacts] = useState(NO_FACTS);
  const [factsTick, setFactsTick] = useState(0);
  useEffect(() => {
    if (!oneId) return undefined;
    let live = true;
    (async () => {
      const ready = await areasReady(oneId);
      const none = { data: null };
      const [k, list, at, held] = await Promise.all([
        fetchSiteItemFacts(oneId), ready ? fetchAreas(oneId) : none, ready ? fetchItemAreas(oneId) : none, ready ? fetchAreaHoldings(oneId) : none,
      ]);
      if (live) setFacts({ site: oneId, kinds: k.error ? null : k.data?.kinds || {}, areas: at.data || {}, list: list.data || [], low: new Set(areasBelowZero(held.data || {}).map((b) => b.itemId)) });
    })().catch(() => { /* the boxes stay away; the list itself is read elsewhere */ });
    return () => { live = false; };
  }, [oneId, factsTick]);
  const siteFacts = facts.site === oneId ? facts : NO_FACTS;
  const hasAreas = !!oneId && siteFacts.list.length > 0;
  const columns = listColumns({ oneSite: oneId, multi: sc.multi, area: hasAreas });

  useEffect(() => { const h = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(h); }, [search]);

  // The venue's own day names the export file (never the device's date: Back Office is often
  // opened in another time zone). Read once, so pressing Export never waits for it.
  const clockSite = oneId || sites[0]?.id || null;
  const [tz, setTz] = useState(null);
  useEffect(() => {
    if (!clockSite) return undefined;
    let live = true;
    getVenueClock(clockSite).then((c) => { if (live) setTz(c?.timezone || null); }).catch(() => { /* the active venue's zone below */ });
    return () => { live = false; };
  }, [clockSite]);

  // one site company, Archived: its archived items whether or not they were still in use (no on_at); the
  // ones taken out of use but not archived yet are read beside them (moreRows)
  const onAt = one && filt.archived ? '' : oneId;
  const filters = useMemo(() => filtersToServer({ ...filt, notAt: oneId ? '' : filt.notAt, onAt }), [filt, oneId, onAt]);
  const sitesArg = useMemo(() => pageSites({ isAll: !!sc.isAll && !oneId, showClosed: !!sc.showClosed, scopeIds: siteIds }), [sc.isAll, sc.showClosed, oneId, siteIds]);
  // the Bought or made and Area boxes are answered here, so they need every row (at most 1,000)
  const wantAll = !!oneId && needsEveryRow(filt);
  const key = JSON.stringify([orgId, sitesArg, q, filters, wantAll]);
  const keyRef = useRef(key);
  useEffect(() => { keyRef.current = key; }, [key]);

  // The rows the server's page leaves out (kept after it, never counted twice): what the search finds by a
  // supplier's code or a category name, and, for one site on Archived, the items taken out of use.
  const moreRows = useCallback(async (have) => {
    const ids = have.map((r) => r.id);
    const out = q ? await searchMore(stockApi, { orgId, sites: sitesArg, q, filters, cats, byCode: itemIdsBySupplierCode, have: ids }) : [];
    if (one && oneId && filt.archived) {
      const r = await stockApi.itemsPage({ orgId, sites: sitesArg, search: q || null, filters: { ...filters, archived: false, not_at: oneId }, after: null, limit: PAGE });
      const seen = new Set([...ids, ...out.map((x) => x.id)]);
      out.push(...(r.data?.rows || []).filter((x) => !seen.has(x.id)));
    }
    return out;
  }, [orgId, sitesArg, q, filters, cats, one, oneId, filt.archived]);
  const moreRef = useRef(moreRows);
  useEffect(() => { moreRef.current = moreRows; }, [moreRows]);

  // The first page for this scope, search and filters (state is set only when the answer lands).
  useEffect(() => {
    if (!orgId) return undefined;
    let live = true;
    (async () => {
      const r = await stockApi.itemsPage({ orgId, sites: sitesArg, search: q || null, filters, after: null, limit: PAGE });
      const all = [...(r.data?.rows || [])];
      let next = r.data?.next || null;
      let error = r.error || null;
      while (live && wantAll && next && all.length < MAX_ROWS) {
        const p = await stockApi.itemsPage({ orgId, sites: sitesArg, search: q || null, filters, after: next, limit: PAGE });
        if (p.error) { error = p.error; break; }
        all.push(...(p.data?.rows || []));
        next = p.data?.next || null;
      }
      if (!live) return;
      setPage({ key, rows: all, next, total: r.data?.total ?? null, error });
      const extra = r.error ? [] : await moreRef.current(all);
      if (live && extra.length) setPage((p) => (p.key === key ? withMore(p, extra) : p));
    })();
    return () => { live = false; };
  }, [orgId, sitesArg, q, filters, key, wantAll]);

  // Categories and suppliers for the filter boxes.
  useEffect(() => {
    if (!orgId) return undefined;
    let live = true;
    stockApi.categories(orgId).then((r) => { if (live && !r.error) setCats(r.data || []); });
    return () => { live = false; };
  }, [orgId, catsTick]);
  useEffect(() => {
    if (!orgId) return undefined;
    let live = true;
    (async () => {
      const all = [];
      let after = null;
      for (let i = 0; i < MAX_ROWS / PAGE; i++) {
        const r = await stockApi.suppliersPage({ orgId, sites: sitesArg, search: null, filters: null, after });
        if (!live || r.error) break;
        all.push(...(r.data?.rows || []));
        after = r.data?.next || null;
        if (!after) break;
      }
      if (live) setSups(all.filter((s) => !s.archived_at).map((s) => ({ id: s.id, name: s.name })));
    })();
    return () => { live = false; };
  }, [orgId, sitesArg]);

  const loading = page.key !== key;
  const rows = useMemo(() => (loading ? [] : siteFilterRows(page.rows, oneId ? filt : null, siteFacts, oneId)), [loading, page.rows, filt, siteFacts, oneId]);
  const total = wantAll ? rows.length : page.total;
  const tickedRows = useMemo(() => rows.filter((r) => ticked.has(r.id)), [rows, ticked]);

  /**
   * Read again only these rows (a cell saved, a bulk box closed): stock_items_page with the same scope,
   * search and filters plus { ids }, 100 ids a call. Each row is put back in its place; a row that no
   * longer fits the list goes, as a full read would do. The other loaded pages are left alone, so one
   * tick at 50 sites never reads every page again.
   */
  const refreshRows = useCallback(async (ids) => {
    const want = [...new Set((ids || []).filter(Boolean))];
    if (!want.length) return;
    const at = key;
    const got = [];
    for (let i = 0; i < want.length && i < MAX_ROWS; i += PAGE) {
      const r = await stockApi.itemsPage({ orgId, sites: sitesArg, search: q || null, filters: { ...(filters || {}), ids: want.slice(i, i + PAGE) }, after: null, limit: PAGE });
      if (r.error) { if (keyRef.current === at) setPage((p) => ({ ...p, error: r.error })); return; }
      got.push(...(r.data?.rows || []));
    }
    // a row found by its supplier's code or its category never fits the server's own search: read it by id alone
    const left = want.filter((id) => page.extra?.has(id) && !got.some((x) => x.id === id)).slice(0, PAGE);
    if (left.length) got.push(...((await stockApi.itemsPage({ orgId, sites: sitesArg, search: null, filters: { ids: left }, after: null, limit: PAGE })).data?.rows || []));
    if (keyRef.current === at) setPage((p) => (p.key === at ? { ...p, ...replaceRows(p, want, got), error: null } : p));
  }, [key, orgId, sitesArg, q, filters, page.extra]);

  /** Read again every row on screen (the pages already loaded, at most 1,000), keeping the place. */
  // Ask once per item which of the loaded rows a recipe makes (100 ids a call, the rows only).
  useEffect(() => {
    const chunks = madeAskChunks(page.rows, madeAsked.current);
    if (!chunks.length) return undefined;
    let live = true;
    chunks.forEach((ids) => {
      ids.forEach((id) => madeAsked.current.add(id));
      stockApi.madeItems(ids).then((r) => {
        if (r.error) { ids.forEach((id) => madeAsked.current.delete(id)); return; }
        const got = (r.data || []).map((x) => x.output_item_id).filter(Boolean);
        if (live && got.length) setMade((m) => { const n = new Set(m); got.forEach((id) => n.add(id)); return n; });
      });
    });
    return () => { live = false; };
  }, [page.rows]);

  const refresh = useCallback(async () => {
    const want = Math.min(Math.max(page.rows.length, PAGE), MAX_ROWS);
    const at = key;
    const got = [];
    let after = null;
    let next = null;
    let total = null;
    for (let i = 0; i < MAX_ROWS / PAGE; i++) {
      const r = await stockApi.itemsPage({ orgId, sites: sitesArg, search: q || null, filters, after, limit: PAGE });
      if (r.error) { if (keyRef.current === at) setPage((p) => ({ ...p, error: r.error })); return; }
      if (i === 0) total = r.data?.total ?? null;
      got.push(...(r.data?.rows || []));
      next = r.data?.next || null;
      after = next;
      if (!next || got.length >= want) break;
    }
    if (keyRef.current === at) setPage({ key: at, rows: got, next, total, error: null });
    setFactsTick((t) => t + 1);
    const extra = await moreRef.current(got);
    if (keyRef.current === at && extra.length) setPage((p) => (p.key === at ? withMore(p, extra) : p));
  }, [page.rows.length, key, orgId, sitesArg, q, filters]);

  const more = async () => {
    if (!page.next || moreBusy) return;
    const at = key;
    setMoreBusy(true);
    const r = await stockApi.itemsPage({ orgId, sites: sitesArg, search: q || null, filters, after: page.next, limit: PAGE });
    setMoreBusy(false);
    if (r.error) { toast(r.error.message, 'error'); return; }
    setPage((p) => {
      if (p.key !== at) return p;
      const have = new Set(p.rows.map((x) => x.id));
      return { ...p, rows: [...p.rows, ...(r.data?.rows || []).filter((x) => !have.has(x.id))], next: r.data?.next || null };
    });
  };

  const afterQueued = (queued, again = null, rowIds = []) => {
    const ids = jobIdsOf(queued);
    if (ids.length) { setJobs(ids); setRetry(() => again); setRetryRows(rowIds); toast(queuedWords(queued, { one }), 'info'); }
  };

  // ── one cell at a time (Sites column and Sites grid) ──
  const tickSite = async (row, siteId, on, how = 'runout') => {
    const site = sc.siteName(siteId);
    setSavingKey(`${row.id}|${siteId}`);
    const call = () => (on
      ? stockApi.setItemSites({ items: [row.id], add: [siteId] })
      : stockApi.setItemSites({ items: [row.id], remove: [{ location_id: siteId, mode: how }] }));
    const r = await call();
    setSavingKey(null);
    if (r.error) { toast(r.error.message, 'error'); return r; }
    const refused = r.data?.refused || [];
    if (refused.length) toast(refused[0].error, 'error');
    else if (on) toast(`${row.name} is now stocked at ${site}: on its count sheet and Order pad at once.`);
    else if (how === 'remove') toast(`Removed from ${site}. The row is archived, never deleted.`);
    else toast(`Stop ordering, run out at ${site}. It stays on the count until it reaches zero.`);
    afterQueued(r.queued, call, [row.id]);
    await refreshRows([row.id]);
    return r;
  };

  // A price box answers the cell itself: the database's words go under the box (CellInput).
  const setPriceHere = async (row, siteId, typed) => {
    const site = sc.siteName(siteId);
    const link = linkAt(row, siteId);
    if (!link?.on) return null;
    let v = priceInput(typed);
    if (Number.isNaN(v)) return { error: 'Type a price of 0 or more, or leave it empty to follow the company price.' };
    const sameSupplier = !link.supplier_here || link.supplier_here.supplier_item_id === row.main?.supplier_item_id;
    const company = sameSupplier && row.main?.pack_price != null ? Number(row.main.pack_price) : null;
    // Typing the company price back in means "follow the company price" again (mockup).
    if (v != null && company != null && Math.abs(v - company) < 0.00005) v = null;
    if ((link.price_here ?? null) === v) return null;
    setSavingKey(`${row.id}|${siteId}`);
    const r = await stockApi.saveItemSite(row.id, siteId, { price_here: v }, link.row_version ?? null);
    setSavingKey(null);
    if (r.error) { if (r.conflict) await refreshRows([row.id]); return { error: r.error.message }; }
    toast(v == null ? `Back to the company price at ${site}.` : `Price here at ${site}: ${money(v, sites.find((s) => s.id === siteId)?.currency)}. Only ${site}'s cost moved.`);
    afterQueued(r.queued);
    await refreshRows([row.id]);
    return null;
  };

  // 5.12.318: the area an item lives in, changed on its row; what it holds there moves with it.
  const setAreaHere = async (row, areaId) => {
    const link = linkAt(row, oneId);
    const next = areaId || null;
    if (!link || next === (siteFacts.areas[link.site_item_id] || null)) return;
    setSavingKey(`${row.id}|area`);
    const r = await stockApi.saveItemSite(row.id, oneId, { area_id: next, move_holding: true, by_name: orgCtx?.userName || null }, link.row_version ?? null);
    setSavingKey(null);
    const name = siteFacts.list.find((a) => a.id === next)?.name || 'No area';
    if (r.error) toast(`${row.name}: the area did not change. ${r.error.message}`, 'error');
    else {
      setFacts((f) => ({ ...f, areas: { ...f.areas, [link.site_item_id]: next } }));
      const moved = Number(r.data?.moved_qty) || 0;
      toast(moved > 0 ? `${row.name} moved to ${name} with its ${onHandText(moved, countPackOf(row))}.` : `${row.name} moved to ${name}.`);
    }
    setFactsTick((t) => t + 1);
    await refreshRows([row.id]);
  };

  // ── header buttons ──
  const startCount = async () => {
    const id = await sc.askWhichSite('Start a count');
    if (id) sc.go('stock-counts', { openNew: true });
  };
  const addItem = async () => {
    if (editor || one) { setModal({ kind: 'add_item', local: false, presetSites: siteIds }); return; }
    const id = oneId || await sc.askWhichSite('Add a local item');
    if (id) setModal({ kind: 'add_item', local: true, presetSites: [id] });
  };
  const exportCsv = async (only = null) => {
    let list = only;
    if (!list) {
      list = [...page.rows];
      let after = page.next;
      while (after && list.length < MAX_ROWS) {
        const r = await stockApi.itemsPage({ orgId, sites: sitesArg, search: q || null, filters, after, limit: PAGE });
        if (r.error) { toast(r.error.message, 'error'); return; }
        list.push(...(r.data?.rows || []));
        after = r.data?.next || null;
      }
      list = siteFilterRows([...new Map(list.map((r) => [r.id, r])).values()], oneId ? filt : null, siteFacts, oneId);
      if (after || list.length > MAX_ROWS) toast(`Exported the first ${MAX_ROWS.toLocaleString('en-GB')} items. Narrow the list to export the rest.`, 'info');
    }
    const { headers, rows: out } = exportRows(list, scope, { one });
    // 5.12.57 (batch 8): the site's day, else the active venue's; a file name with no venue zone yet takes the device's day, never London's
    downloadCsv(exportFileName(ymdInTz(new Date(), zoneOr(tz) || Intl.DateTimeFormat().resolvedOptions().timeZone)), toCsv(out, headers));
  };

  // ── bulk bar ──
  const bulkDone = async (res) => {
    const ids = tickedRows.map((r) => r.id);
    setModal(null);
    setTicked(new Set());
    afterQueued(res?.queued, null, ids);
    await refreshRows(ids);
  };
  const archiveTicked = async (items) => {
    const ok = await confirm({
      title: items.length === 1 ? `Archive ${items[0].name}?` : `Archive ${items.length} items?`,
      words: one ? 'Only when you hold none of it and no recipe uses it. Archived items keep their history.' : 'Only when no site holds it. Archived items keep their history.',
      yes: 'Archive', danger: true,
    });
    if (!ok) return;
    const out = bulkOutcome(await runLimited(items.map((it) => () => stockApi.archiveItem(it.id, it.row_version ?? null, true)), 4));
    if (out.failed) toast(out.ok ? `${out.ok} archived. ${out.failed} did not archive: ${out.first}` : out.first, 'error');
    else toast(`Archived ${itemsWords(items)}.`, 'info');
    setTicked(new Set());
    await refreshRows(items.map((it) => it.id));
  };
  const onAction = (kind) => {
    if (kind === 'export') { exportCsv(tickedRows); return; }
    if (kind === 'archive') { archiveTicked(tickedRows); return; }
    setModal({ kind });
  };
  const flip = (id) => setTicked((t) => { const n = new Set(t); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allTicked = rows.length > 0 && rows.every((r) => ticked.has(r.id));
  const flipAll = () => setTicked(allTicked ? new Set() : new Set(rows.map((r) => r.id)));
  const setF = (k, v) => { setFilt((f) => ({ ...f, [k]: v })); setTicked(new Set()); };

  const closeModal = () => setModal(null);
  // 5.12.203: the import running in the background. Kept while Back Office is open (useKeptImport), so
  // opening an item or another section and coming back shows the strip and every note again, until OK.
  // These screens use no browser storage, so a reload forgets the strip; the import itself still finishes.
  const { bgImport, startBgImport, endBgImport, firstFinish } = useKeptImport('items');
  const sub = one
    ? 'What you stock, what you pay for it, and how much you hold.'
    : oneId
    ? `What ${oneName} stocks, at its own price, cost and par.`
    : 'One company list. The Sites column shows where each item is stocked. Click it to change.';

  const pills = (row) => {
    const p = rowPause(row, scope);
    return (
      <>
        {!one && row.local_location_id && <Pill tone="blue" style={{ marginLeft: 6 }}>Local</Pill>}
        {(row.archived_at || (one && linkAt(row, oneId)?.on === false)) && <Pill style={{ marginLeft: 6 }}>Archived</Pill>}
        {!oneId && runningOut(row, scope) && <Pill style={{ marginLeft: 6 }}>Running out</Pill>}
        {p && <Pill tone="warn" style={{ marginLeft: 6 }}>{pauseWords(one ? { until: p.until } : p)}</Pill>}
      </>
    );
  };
  const nameCell = (row) => (
    <Td strong>
      {oneId && siteFacts.low.has(linkAt(row, oneId)?.site_item_id) && <span role="img" aria-label="An area holds this below zero" title="An area holds this item below zero: a transfer or a count puts it right" style={{ color: 'var(--red)', marginRight: 6 }}>●</span>}
      <button type="button" style={linkBtn} onClick={() => onOpen(row.id, { tab: 'sites', siteId: oneId })}>{row.name}</button>
      {row.name_suffix && <span style={grey}> {row.name_suffix}</span>}
      {pills(row)}
    </Td>
  );
  const companyCells = (row) => (
    <>
      <Td>{row.category || <span style={grey}>None</span>}</Td>
      <Td>{typeLabel(row.type)}</Td>
      <Td>{supplierWords(row.main?.supplier_name, row.id, made) || <span style={grey}>None</span>}</Td>
      <Td num>{companyPrice(row)}</Td>
      <Td>
        <SitesPopover row={row} sites={sites}
          onTick={(siteId, on, how) => tickSite(row, siteId, on, how)}
          onOpenSitesTab={() => onOpen(row.id, { tab: 'sites' })}
          canTick={(siteId) => !row.archived_at && !!sc.canEditSite(siteId, 'site_price')} />
      </Td>
      <Td right num>{row.stock_value != null ? money(row.stock_value, cur) : ''}</Td>
    </>
  );
  const oneSiteCells = (row) => {
    const link = linkAt(row, oneId);
    const pack = countPackOf(row);
    const c = row.main?.currency || cur;
    return (
      <>
        <Td>{row.category || <span style={grey}>None</span>}</Td>
        <Td>{supplierWords(link?.supplier_here?.supplier_name || row.main?.supplier_name, row.id, made) || <span style={grey}>None</span>}</Td>
        <Td right num grey={!one && link?.price_here == null} strong={!one && link?.price_here != null}>{packPrice(link?.unit_price, pack, c)}</Td>
        <Td right num>{packPrice(link?.unit_cost, pack, c)}</Td>
        <Td right num>
          {onHandText(link?.on_hand, pack)}
          {isLow(link) && <Pill tone="warn" style={{ marginLeft: 6 }}>Low</Pill>}
          {link?.stop_ordering_at && <Pill style={{ marginLeft: 6 }}>Running out</Pill>}
        </Td>
        <Td right num>{onHandText(link?.par_level, pack)}</Td>
        {hasAreas && (
          <Td>
            <select value={siteFacts.areas[link?.site_item_id] || ''} aria-label={`Area of ${row.name}`} title="The area this item lives in"
              disabled={!link?.on || savingKey === `${row.id}|area` || (one ? !editor : !sc.canEditSite(oneId, 'site_facts'))}
              onChange={(e) => setAreaHere(row, e.target.value)} style={{ ...ui.input, minWidth: 112, padding: '6px 8px' }}>
              <option value="">No area</option>
              {siteFacts.list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </Td>
        )}
        <Td right num>{row.stock_value != null ? money(row.stock_value, cur) : ''}</Td>
      </>
    );
  };

  const searching = !!q || filtersActive(filt);
  const emptyWords = searching
    ? 'No stock items match. Clear the search or a filter to see more.'
    : one ? (editor ? 'No stock items yet. Press + Add item to add one (a crate of cans, a bag of flour, a prep batch), or Import to bring in a file.' : 'No stock items yet.')
    : `No stock items here yet. Press ${editor ? '+ Add item' : '+ Add a local item'} to add one.`;
  const importItems = [
    { label: 'Import CSV', hint: 'Items, suppliers, prices or pars from a spreadsheet.', onClick: () => setModal({ kind: 'import', source: 'csv' }) },
    { label: 'Import from Nory or MarketMan', hint: 'The export file from either system.', onClick: () => setModal({ kind: 'import', source: 'nory_marketman' }) },
  ];

  return (
    <div style={ui.page}>
      {confirmDialog}
      {!oneId && <div style={{ marginBottom: 14 }}><NewSiteBanner /></div>}
      <PageHead title="Stock items" sub={sub}>
        {!oneId && <Segmented value={mode} onChange={setMode} options={[{ value: 'list', label: 'List' }, { value: 'grid', label: 'Sites grid' }]} />}
        {/* v5.11.92 (Drop 4a, contract 2.4): the one site view links to Reports > Stock and GP > Stock value at that site, as of today there. */}
        {oneId && sc.canOpenReports && (
          <Btn kind="link" onClick={() => sc.openReport({ report: 'stock_value', sites: { kind: 'sites', ids: [oneId] }, period: 'last-week', at: ymdInTz(new Date(), zoneOr(tz) || Intl.DateTimeFormat().resolvedOptions().timeZone) })}>See the report</Btn>
        )}
        {sc.canOpen('stock-counts') && <Btn onClick={startCount}>Start a count</Btn>}
        {editor && <Btn onClick={() => setModal({ kind: 'categories' })}>Categories</Btn>}
        {editor && <MenuButton label="Import" items={importItems} small={false} />}
        {editor && <Btn onClick={() => exportCsv()}>Export</Btn>}
        {editor && sc.multi && <Btn onClick={() => setModal({ kind: 'copy_site' })}>Copy a site</Btn>}
        {(editor || sc.multi) && <Btn kind="primary" onClick={addItem}>{editor ? '+ Add item' : '+ Add a local item'}</Btn>}
      </PageHead>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', margin: '14px 0 12px' }}>
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search name, SKU or barcode" aria-label="Search name, SKU or barcode"
          style={{ ...ui.input, width: 260, maxWidth: '100%' }} />
        <select value={filt.category} onChange={(e) => setF('category', e.target.value)} aria-label="Category" style={pickStyle}>
          <option value="">Category: any</option>
          {cats.filter((c) => !c.archived_at).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          <option value="none">No category</option>
        </select>
        <select value={filt.type} onChange={(e) => setF('type', e.target.value)} aria-label="Type" style={pickStyle}>
          <option value="">Type: any</option>
          {ITEM_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
        <select value={filt.supplier} onChange={(e) => setF('supplier', e.target.value)} aria-label="Supplier" style={pickStyle}>
          <option value="">Supplier: any</option>
          {sups.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
        {oneId && siteFacts.kinds && (
          <select value={filt.how} onChange={(e) => setF('how', e.target.value)} aria-label="Purchased or made" style={pickStyle}>
            <option value="">Purchased or made: any</option>
            {KIND_CHOICES.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
          </select>
        )}
        {hasAreas && (
          <select value={filt.area} onChange={(e) => setF('area', e.target.value)} aria-label="Area" style={pickStyle}>
            <option value="">Area: any</option>
            {siteFacts.list.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            <option value="none">No area</option>
          </select>
        )}
        {!oneId && (
          <select value={filt.notAt} onChange={(e) => setF('notAt', e.target.value)} aria-label="Not at" style={pickStyle}>
            <option value="">Not at: any site</option>
            {sites.map((s) => <option key={s.id} value={s.id}>Not at {s.name}</option>)}
          </select>
        )}
        {filterChips(sc.multi).map((c) => (
          <Btn key={c.key} small kind={filt[c.key] ? 'soft' : 'ghost'} aria-pressed={!!filt[c.key]} onClick={() => setF(c.key, !filt[c.key])}
            style={filt[c.key] ? { borderColor: 'var(--acc)', color: 'var(--t1)' } : undefined}>{c.label}</Btn>
        ))}
        {!loading && total != null && <span style={{ ...ui.sub, marginLeft: 'auto' }}>{Number(total).toLocaleString('en-GB')} {Number(total) === 1 ? 'item' : 'items'}</span>}
      </div>

      {bgImport && (
        <ImportRunningStrip key={bgImport.queueId} queueId={bgImport.queueId} jobId={bgImport.jobId} fileName={bgImport.fileName} agreedRows={bgImport.agreedRows}
          onFinished={(job) => { if (!firstFinish(bgImport.queueId)) return; refresh(); if (job?.status === 'done') { const t = importFinishedToast(job); toast(t.words, t.tone); } }}
          onDismiss={endBgImport} />
      )}

      {editor && (ticked.size > 0 || jobs.length > 0) && (
        <div style={{ marginBottom: 12 }}>
          <BulkBar count={ticked.size} multi={sc.multi} onAction={onAction}
            onClear={() => { setTicked(new Set()); setJobs([]); setRetry(null); setRetryRows([]); }}
            jobs={jobs} onRetry={retry ? async () => { const r = await retry(); afterQueued(r?.queued, retry, retryRows); await refreshRows(retryRows); } : null} />
        </div>
      )}

      {page.error && !loading && <div style={{ marginBottom: 12 }}><ErrorLine error={page.error} /></div>}

      {mode === 'grid' && !oneId ? (
        <>
          <div style={{ ...ui.sub, marginBottom: 8 }}>{activeWord('Grey')} price = follows the company price. Type a price to set the price here.</div>
          {loading ? <div style={card}><EmptyLine>Loading…</EmptyLine></div> : !rows.length ? <div style={card}><EmptyLine>{emptyWords}</EmptyLine></div> : (
            <SitesGrid rows={rows} sites={sites} onOpen={(id) => onOpen(id, { tab: 'sites' })}
              onTick={(row, siteId, on, how) => tickSite(row, siteId, on, how)}
              onPrice={setPriceHere}
              canPrice={(siteId) => !!sc.canEditSite(siteId, 'site_price')}
              savingKey={savingKey} />
          )}
        </>
      ) : (
        loading ? <div style={card}><EmptyLine>Loading…</EmptyLine></div> : !rows.length ? <div style={card}><EmptyLine>{emptyWords}</EmptyLine></div> : (
          <TableWrap minWidth={oneId ? (hasAreas ? 1000 : 920) : 940}>
            <thead>
              <tr>
                {editor && <Th><input type="checkbox" checked={allTicked} onChange={flipAll} aria-label="Check every item on screen" /></Th>}
                {columns.map((c) => <Th key={c.key} right={c.right}>{c.label}</Th>)}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  {editor && <Td><input type="checkbox" checked={ticked.has(row.id)} onChange={() => flip(row.id)} aria-label={`Check ${row.name}`} /></Td>}
                  {nameCell(row)}
                  {oneId ? oneSiteCells(row) : companyCells(row)}
                </tr>
              ))}
            </tbody>
          </TableWrap>
        )
      )}
      {!loading && <div style={{ marginTop: 10 }}><ShowMore next={page.next} busy={moreBusy} onMore={more} /></div>}

      {modal?.kind === 'add_sites' && <AddToSitesModal items={tickedRows} sites={openSites} groups={openGroups} onDone={bulkDone} onClose={closeModal} />}
      {modal?.kind === 'remove_sites' && <RemoveFromSitesModal items={tickedRows} sites={sites} groups={groups} onDone={bulkDone} onClose={closeModal} />}
      {modal?.kind === 'run_out' && <RunOutModal items={tickedRows} sites={sites} groups={groups} onDone={bulkDone} onClose={closeModal} />}
      {modal?.kind === 'set_par' && <SetParModal items={tickedRows} sites={sites} groups={groups} onDone={bulkDone} onClose={closeModal} />}
      {modal?.kind === 'category' && <ChangeCategoryModal items={tickedRows} orgId={orgId} onDone={bulkDone} onClose={closeModal} />}
      {modal?.kind === 'pause' && <PauseModal items={tickedRows} sites={sites} groups={groups} onDone={bulkDone} onClose={closeModal} />}
      {modal?.kind === 'prices' && <ChangePricesModal target={{ itemIds: tickedRows.map((r) => r.id) }} sites={sites} orgId={orgId} onDone={bulkDone} onClose={closeModal} />}
      {modal?.kind === 'categories' && <CategoriesModal orgId={orgId} onClose={() => { closeModal(); setCatsTick((t) => t + 1); refresh(); }} />}
      {modal?.kind === 'add_item' && <AddItemModal orgCtx={orgCtx} local={!!modal.local} presetSites={modal.presetSites} onClose={closeModal}
        onSaved={(made) => {
          closeModal();
          // one site: the new item stays open, as it always did there, to count it in and set its par (a made item: its recipe)
          if (one && made?.id) { onOpen(made.id, { tab: made.kind === 'MADE' ? 'recipe' : 'sites', siteId: oneId }); return; }
          refresh();
        }} />}
      {modal?.kind === 'import' && <ImportModal orgId={orgId} sites={sites} source={modal.source} onStarted={startBgImport} onClose={() => { closeModal(); refresh(); }} />}
      {modal?.kind === 'copy_site' && <CopySiteModal sites={allSites} onClose={() => { closeModal(); refresh(); }} />}
    </div>
  );
}
