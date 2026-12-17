// src/backoffice/sections/stock/items/ItemPage.jsx
//
// MULTI SITE STOCK Drop 1 (mockup scrItem): one company stock item, for every company (5.12.318).
//
//   Header   ‹ Stock items, the name (Local pill on a local item), '<category> · <type> · main
//            supplier <supplier> · <sites text>', Clone, Archive, Make it a company item (a local
//            item, company editors), and '<site> catching up' while queued saves run.
//   Tabs     Details | Packs | Suppliers | Sites | Used in | Changes (itemTabs). It opens on Sites.
//   Data     one stock_item_detail read, read again after every save and on "Keep theirs".
//
// ONE SITE COMPANY (`one`, 5.12.318): the same page in words for one site. On hand, Cost and Value sit
// under the name, Sites is Stock and price (ThisSiteTab.jsx), and nothing names a site, a local item or head
// office. Restore also puts the item back in use (oneSiteItem.bringBack). Notes typed on the older one
// site screen live on the site's own row: they are read with the item and shown on Details (siteExtra).
// A made item has a Recipe tab in every company (ItemRecipeTab.jsx).
//
// Who may change what: a company editor (Stock control 'All sites' in this company with Inventory,
// or an owner of this company, or ServOS staff), or anyone on their own LOCAL item. Everyone else
// sees the company fields greyed under the lock line ("Set by head office. Ask ... to change it.")
// with Suggest a change, and on the Sites tab only their own sites. The database enforces all of it
// (stock_co__guard and the 0b locks); the screen only greys what it would refuse.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../../store';
import { useStockScope } from '../../../StockScope';
import { stockApi } from '../../../../lib/stock/stockApi';
import { getLocationConfig } from '../../../../lib/locationTime';
import { ymdInZone } from '../../../../lib/venueDate';
import { sitesText } from '../../../../lib/stock/siteScope';
import { pauseWords } from '../../../../lib/stock/pauseRules';
import { itemTabs, madeAnywhere, startTabOf, canEditItem, homeSiteOf, supplierHeadWords, toPackQty } from '../../../../lib/stock/itemPageRules';
import { countPackOf, packPrice, packQtyWords } from '../../../../lib/stock/packPrice';
import { money } from '../../../../lib/currency';
import { bringBack, siteRow, usedPackId } from '../../../../lib/stock/oneSiteItem';
import { fetchSiteItemRow } from '../../../../lib/stock/siteItemReads';
import { Btn, Pill, PageHead, TabBar, CatchingUp, ErrorLine, useConfirm, uiSv as ui } from '../stockUi';
import LockLine from '../LockLine';
import ItemDetailsTab from './ItemDetailsTab';
import ItemPacksTab from './ItemPacksTab';
import ItemSuppliersTab from './ItemSuppliersTab';
import ItemSitesTab from './ItemSitesTab';
import ThisSiteTab from './ThisSiteTab';
import ItemRecipeTab from './ItemRecipeTab';
import ItemUsedInTab from './ItemUsedInTab';
import ItemChangesTab from './ItemChangesTab';
import CloneItemModal from './CloneItemModal';

const TYPE_WORDS = Object.freeze({ food: 'Food', drink: 'Drink', other: 'Other' });
const page = { ...ui.page, background: 'var(--bg0)', minHeight: '100%', boxSizing: 'border-box' };

export default function ItemPage({ itemId, startTab = 'sites', focusSiteId = null, orgCtx, onBack, onOpenItem }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  const one = !sc.multi;
  const oneId = one ? sc.oneSite?.id || null : null;
  const [tab, setTab] = useState(() => startTabOf(itemTabs(sc.multi, { made: true }), startTab));
  const [state, setState] = useState({ detail: null, error: null, loading: true });
  const [tz, setTz] = useState(null);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [recipeDirty, setRecipeDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, confirmDialog] = useConfirm();
  const seq = useRef(0);
  const say = (words, tone = 'success') => { try { showToast?.(words, tone); } catch { /* no toast, no harm */ } };

  // the newest read wins: an older answer that lands late is dropped
  const take = useCallback((r, mine) => {
    if (mine !== seq.current) return;
    setState((old) => ({ detail: r.error ? old.detail : r.data, error: r.error || null, loading: false }));
  }, []);
  // one site: what the site's own row says too (its notes, and its place from before stock areas). The
  // notes on that row are the ones the venue typed, so they are the item's notes here.
  const readItem = useCallback(async () => {
    const r = await stockApi.itemDetail(itemId);
    const at = oneId && r.data ? siteRow(r.data, oneId)?.site_item_id : null;
    if (!at) return r;
    const extra = (await fetchSiteItemRow(at, oneId)).data || null;
    return extra ? { ...r, data: { ...r.data, item: { ...r.data.item, notes: extra.notes ?? r.data.item?.notes ?? null }, site_extra: extra } } : r;
  }, [itemId, oneId]);
  const load = useCallback(async () => {
    const mine = ++seq.current;
    take(await readItem(), mine);
  }, [readItem, take]);
  useEffect(() => {
    const mine = ++seq.current;
    readItem().then((r) => take(r, mine));
  }, [readItem, take]);

  // a page opened on another item (Clone opens the copy) shows Loading until that item's read lands
  const detail = state.detail && (!itemId || state.detail.item?.id === itemId
    || (state.detail.sites || []).some((s) => s.site_item_id === itemId)) ? state.detail : null;
  const item = detail?.item || null;
  const made = madeAnywhere(detail);
  const tabs = useMemo(() => itemTabs(sc.multi, { made }), [sc.multi, made]);
  const siteIds = useMemo(() => (sc.sites || []).map((s) => s.id), [sc.sites]);
  const homeSiteId = detail ? homeSiteOf(detail, siteIds, sc.homeSite) : null;
  useEffect(() => {
    if (!homeSiteId) return undefined;
    let live = true;
    getLocationConfig(homeSiteId).then((c) => { if (live) setTz(c?.timezone || null); }).catch(() => {});
    return () => { live = false; };
  }, [homeSiteId]);

  if (!detail) {
    return (
      <div style={page}>
        <Btn small onClick={onBack}>‹ Stock items</Btn>
        <div style={{ marginTop: 14 }}>
          {state.loading ? <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div> : <ErrorLine error={state.error} />}
        </div>
      </div>
    );
  }

  const companyEditor = !!sc.canEditCompany('inventory');
  const editable = canEditItem({ companyEditor, item, siteIds });
  const isLocal = sc.multi && (!!item.local_location_id || detail.local === true);
  const here = one ? siteRow(detail, oneId) : null;
  const inUse = !here || here.on_here !== false;                 // one site: taken out of use there reads Archived
  const shownTab = tabs.some((t) => t.value === tab) ? tab : 'details';   // the Recipe tab goes when an item stops being made
  const localName = item.local_location_id ? (sc.siteName(item.local_location_id) || 'its site') : '';
  const mainId = one ? usedPackId(detail, oneId) : item.main_supplier_item_id;
  const mainSi = (detail.supplier_items || []).find((s) => s.id === mainId) || null;
  const onIds = (detail.sites || []).filter((s) => s.on_here).map((s) => s.location_id);
  const where = sc.multi ? sitesText({ onIds, scopeIds: siteIds, siteById: sc.siteById, localId: item.local_location_id || null }) : '';
  const sub = [
    item.category_name || item.category || 'No category',
    TYPE_WORDS[item.type] || null,
    one ? `${made ? 'Made here' : 'Purchased'}, kept in ${item.base_unit || 'each'}` : null,
    one && made && !mainSi ? null : supplierHeadWords(mainSi, detail.supplier_items),
    where || null,
  ].filter(Boolean).join(' · ');
  const today = ymdInZone(new Date(), tz);
  const pausedAll = !!item.paused_from && (!today || (item.paused_from <= today && (!item.paused_until || today <= item.paused_until)));

  const archive = async () => {
    const toArchive = !item.archived_at && inUse;
    if (toArchive) {
      const ok = await confirm({ title: `Archive ${item.name}?`, words: one ? 'Only when you hold none of it and no recipe uses it. Archived items keep their history.' : 'Only when no site holds it. Archived items keep their history.', yes: 'Archive', no: 'Go back', danger: true });
      if (!ok) return;
    }
    setBusy(true);
    const version = detail.row_version ?? item.row_version ?? null;
    const r = !toArchive && one
      ? await bringBack(stockApi, { id: item.id, version, archived: !!item.archived_at, on: inUse && !here?.stop_ordering_at, siteId: oneId })
      : await stockApi.archiveItem(item.id, version, toArchive);
    setBusy(false);
    if (r.error) { say(r.error.message, 'error'); load(); return; }
    say(toArchive ? `${item.name} archived. Its history is kept.` : `${item.name} is back in the list.`);
    load();
  };
  const makeCompany = async () => {
    const ok = await confirm({ title: `Make ${item.name} a company item?`, words: `It stays at ${localName}. You can then add it to other sites on the Sites tab.`, yes: 'Make it a company item', no: 'Go back' });
    if (!ok) return;
    setBusy(true);
    const r = await stockApi.makeCompanyRecord('item', item.id, detail.row_version ?? item.row_version ?? null);
    setBusy(false);
    if (r.error) { say(r.error.message, 'error'); load(); return; }
    say(`${item.name} is now a company item. It stays at ${localName}.`);
    load();
  };

  const showLock = !editable && (shownTab === 'details' || shownTab === 'packs' || shownTab === 'suppliers');
  // 5.12.318: what is typed on the Recipe tab and not saved is never lost without asking
  const mayLeave = async () => !recipeDirty || confirm({ title: 'Leave without saving?', words: 'What you changed on the recipe is not saved yet.', yes: 'Leave', no: 'Stay here', danger: true });
  const openTab = async (t) => { if (t !== shownTab && await mayLeave()) setTab(t); };
  const leave = async () => { if (await mayLeave()) onBack?.(); };
  const common = { detail, editable, reload: load, readItem, focusSiteId, orgCtx, homeSiteId, tz, onTab: openTab };
  const title = (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span>{item.name}</span>
      {isLocal && <Pill tone="blue" title={localName ? `Local to ${localName}` : undefined}>Local</Pill>}
      {(item.archived_at || !inUse) && <Pill tone="neutral">Archived</Pill>}
      {pausedAll && <Pill tone="warn">{pauseWords({ everywhere: sc.multi, until: item.paused_until })}</Pill>}
    </span>
  );

  return (
    <div style={page}>
      <PageHead title={title} sub={sub} back="‹ Stock items" onBack={leave}>
        <CatchingUp entityIds={[item.id]} />
        {companyEditor && <Btn disabled={busy} onClick={() => setCloneOpen(true)}>Clone</Btn>}
        {editable && <Btn disabled={busy} onClick={archive}>{item.archived_at || !inUse ? 'Restore' : 'Archive'}</Btn>}
        {isLocal && companyEditor && <Btn kind="soft" disabled={busy} onClick={makeCompany}>Make it a company item</Btn>}
      </PageHead>

      {one && here && <HeadFacts detail={detail} row={here} currency={mainSi?.currency || sc.siteById?.get?.(oneId)?.currency || null} />}

      <div style={{ marginTop: 14 }}>
        <TabBar tabs={tabs} value={shownTab} onChange={openTab} />
      </div>

      <div style={{ marginTop: 14, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12 }}>
        {state.error && <ErrorLine error={state.error} />}
        {showLock && <LockLine kind="company" entity="item" id={item.id} recordName={item.name} />}
        {shownTab === 'details' && <ItemDetailsTab key={`details:${detail.row_version ?? item.row_version ?? 0}`} {...common} />}
        {shownTab === 'packs' && <ItemPacksTab {...common} />}
        {shownTab === 'suppliers' && <ItemSuppliersTab {...common} />}
        {shownTab === 'sites' && (one ? <ThisSiteTab {...common} siteId={oneId} siteExtra={detail.site_extra || null} /> : <ItemSitesTab {...common} />)}
        {shownTab === 'recipe' && <ItemRecipeTab detail={detail} siteId={oneId} reload={load} onDirty={setRecipeDirty} />}
        {shownTab === 'usedin' && <ItemUsedInTab {...common} />}
        {shownTab === 'changes' && <ItemChangesTab {...common} />}
      </div>

      {cloneOpen && (
        <CloneItemModal detail={detail} sites={sc.sites} onClose={() => setCloneOpen(false)}
          onDone={(newId) => { setCloneOpen(false); if (newId && onOpenItem) onOpenItem(newId, { tab: 'sites' }); else load(); }} />
      )}
      {confirmDialog}
    </div>
  );
}

/** One site: On hand, Cost and Value under the name, on every tab (as the older one site screen had them). */
function HeadFacts({ detail, row, currency }) {
  const pack = countPackOf(detail);
  const held = Number(row.on_hand) || 0;
  const cost = row.current_cost == null ? null : Number(row.current_cost);
  const facts = [
    ['On hand', packQtyWords(toPackQty(held, pack) ?? 0, pack, detail?.item?.base_unit)],
    ['Cost', cost == null ? 'None yet' : packPrice(cost, pack, currency)],
    ['Value', cost == null ? 'None yet' : money(Math.max(0, held) * cost, currency)],
  ];
  return (
    <dl style={{ display: 'flex', flexWrap: 'wrap', gap: '8px 36px', margin: '16px 0 0' }}>
      {facts.map(([label, words]) => (
        <div key={label}>
          <dt style={{ fontSize: 15, color: 'var(--t2)' }}>{label}</dt>
          <dd style={{ margin: 0, fontSize: 22, fontWeight: 700, color: held < 0 && label === 'On hand' ? 'var(--red)' : 'var(--t1)', fontVariantNumeric: 'tabular-nums' }}>{words}</dd>
        </div>
      ))}
    </dl>
  );
}
