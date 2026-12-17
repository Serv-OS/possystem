// src/backoffice/sections/stock/items/ThisSiteTab.jsx
//
// 5.12.318 (owner's rule: every function for every company, one site too): the item page's "This site" tab
// of a ONE SITE company. A many site company has ItemSitesTab (one block a site) in its place. Everything
// that block sets is here, for the one site, as a calm form with no site named:
//   How you buy it   Supplier (orderFromPack: the pack that sets the cost, and the main supplier), Price
//                    (savePrice: what the site pays), Cost, Last paid, Purchased or made
//   In use           Area (and whether its stock moves too), Track this item, Sold directly, Paused and its
//                    days, Stop ordering and run out, Order it again
//   Stock            StockTab, the older one site Stock tab whole: set a count, where the stock sits, par,
//                    reorder and min in the pack people count in, Par by day with Suggest from the forecast,
//                    the "time to order" line, every movement
// An item that is no longer in use says so, with one button to bring it back. Each box saves when it is
// changed; the database's words show when it refuses.

import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../../store';
import { useStockScope } from '../../../StockScope';
import { stockApi } from '../../../../lib/stock/stockApi';
import { fetchItemAreaHoldings } from '../../../../lib/stock/areas';
import { packPrice, packQtyWords } from '../../../../lib/stock/packPrice';
import { pauseWords } from '../../../../lib/stock/pauseRules';
import { siteRowModel, queuedNote, lastPaidWords, siteDraftOf, toPackQty, hasParByDay, KIND_CHOICES } from '../../../../lib/stock/itemPageRules';
import { bringBack, oldPlaceWords, orderFromPack, pauseOneSite, savePrice, sitePrice, siteRow, typedPrice, usedPackId } from '../../../../lib/stock/oneSiteItem';
import { Btn, Pill, Popover, Field, Notice, CellInput, SavedTick, uiSv as ui } from '../stockUi';
import { useSiteTaxWords } from '../useSiteRegion';
import StockTab from './StockTab';

const grid = { display: 'grid', gap: '4px 20px', gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))' };
const tickRow = { display: 'flex', gap: 10, alignItems: 'center', minHeight: 48, fontSize: 17, color: 'var(--t1)', cursor: 'pointer' };
const box = { width: 20, height: 20, flexShrink: 0 };
const fact = { fontSize: 17, color: 'var(--t1)', minHeight: 48, display: 'flex', alignItems: 'center', fontVariantNumeric: 'tabular-nums' };
const none = { color: 'var(--t3)' };

export default function ThisSiteTab({ detail, reload, orgCtx = null, tz = null, siteId = null, siteExtra = null, onTab = null }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  const item = detail?.item || {};
  const editor = !!sc.canEditCompany('inventory');
  const locked = !editor || !!item.archived_at;
  const site = useMemo(() => ({ ...(sc.siteById?.get?.(siteId) || {}), id: siteId, name: '' }), [sc.siteById, siteId]);
  const m = useMemo(() => siteRowModel(site, detail, sc), [site, detail, sc]);
  const row = siteRow(detail, siteId);
  const usedId = usedPackId(detail, siteId);
  const used = (detail?.supplier_items || []).find((s) => s && s.id === usedId && !s.archived_at) || null;
  const paid = sitePrice(used, siteId);
  const currency = used?.currency || m.currency;
  const tw = useSiteTaxWords(siteId);
  // two packs from one supplier are told apart by the pack
  const supplierName = (c) => (m.supplierChoices.filter((x) => x.name === c.name).length > 1
    ? `${c.name}, ${(detail?.supplier_items || []).find((s) => s && s.id === c.id)?.pack_description || 'another pack'}` : c.name);
  const everywhere = !!item.paused_from;
  const paused = m.paused || everywhere;
  const until = m.paused ? m.pausedUntil : item.paused_until || null;

  const [busy, setBusy] = useState(null);
  const [saved, setSaved] = useState(null);
  const [error, setError] = useState(null);
  const [areas, setAreas] = useState(null);
  const [holdings, setHoldings] = useState({});
  const [moveToo, setMoveToo] = useState(true);
  const say = (words, tone = 'success') => { try { showToast?.(words, tone); } catch { /* no toast, no harm */ } };
  useEffect(() => { if (!saved) return undefined; const t = setTimeout(() => setSaved(null), 2000); return () => clearTimeout(t); }, [saved]);

  useEffect(() => {
    if (!siteId) return undefined;
    let live = true;
    stockApi.siteAreas(siteId).then((r) => { if (live) setAreas(r.error ? [] : r.data || []); });
    return () => { live = false; };
  }, [siteId]);
  useEffect(() => {
    if (!siteId || !row?.site_item_id) return undefined;
    let live = true;
    fetchItemAreaHoldings(row.site_item_id, siteId).then((r) => { if (live) setHoldings(r?.data || {}); }).catch(() => {});
    return () => { live = false; };
  }, [siteId, row?.site_item_id, row?.on_hand, row?.area_id]);

  /** One change: what the database refused is said under the form, and the page reads the item again. */
  const run = async (key, call, okWords, { cell = false } = {}) => {
    setBusy(key); setError(null);
    const r = await call();
    setBusy(null);
    if (r?.error) {
      if (!cell) setError(r.error.message);
      await reload?.();
      return { error: r.error };
    }
    setSaved(key);
    const words = typeof okWords === 'function' ? okWords(r?.data) : okWords;
    const note = queuedNote(r?.queued, { one: true });
    if (words) say(note ? `${words} ${note}` : words);
    await reload?.();
    return true;
  };
  const patch = (key, p, words) => run(key, () => stockApi.saveItemSite(item.id, siteId, p, m.rowVersion), words);
  const how = (key, siteValues, words) => run(key, () => stockApi.saveItem({ item: { id: item.id, location_id: siteId, site: siteValues }, version: detail?.row_version ?? item.row_version ?? null }), words);

  const commitPrice = async (typed) => {
    const p = typedPrice(typed, paid.price);
    if (p.skip) return true;
    if (p.error) return { error: p.error };
    return run('price', () => savePrice(stockApi, { si: used, siteId, price: p.price }), 'Price saved. The cost follows it.', { cell: true });
  };
  const pickSupplier = (id) => {
    const si = (detail?.supplier_items || []).find((s) => s && s.id === id);
    if (si && id !== usedId) run('supplier', () => orderFromPack(stockApi, { si, siteId }), `You order it from ${si.supplier_name || 'this supplier'} now, and its price sets the cost.`);
  };
  const held = m.areaId ? Number(holdings[m.areaId]) || 0 : 0;
  const pickArea = (id) => {
    const next = id || null;
    if (next === (m.areaId || null)) return;
    const name = (areas || []).find((a) => a.id === next)?.name || 'No area';
    patch('area', { area_id: next, move_holding: moveToo, by_name: orgCtx?.userName || null }, (d) => {
      const moved = Number(d?.moved_qty) || 0;
      return moved > 0 ? `Area: ${name}. ${packQtyWords(toPackQty(moved, m.countPack), m.countPack, item.base_unit)} moved with it.` : `Area: ${name}.`;
    });
  };
  const pause = (v) => run('paused', () => pauseOneSite(stockApi, { items: [item.id], siteId, ...v, everywhere }), v.paused ? `${pauseWords({ until: v.until })}.` : 'No longer paused.');
  const stopOrdering = () => run('runout', async () => {
    const r = await stockApi.setItemSites({ items: [item.id], remove: [{ location_id: siteId, mode: 'runout' }] });
    const refused = (r.data?.refused || [])[0];
    return refused ? { ...r, error: new Error(refused.error) } : r;
  }, 'No more orders. It stays on the count until it reaches zero.');
  const useAgain = () => run('runout', () => bringBack(stockApi, {
    id: item.id, version: detail?.row_version ?? item.row_version ?? null, archived: !!item.archived_at, on: m.on && !m.runningOut, siteId,
  }), `${item.name} is in use again: on the count sheet and the Order pad at once.`);

  const draft = useMemo(() => siteDraftOf(detail, siteId), [detail, siteId]);
  const oldPlace = oldPlaceWords(siteExtra?.storage_location, areas);
  const tick = (key) => (saved === key ? <SavedTick /> : null);

  if (!m.on || item.archived_at) {
    return (
      <div style={{ ...ui.card, display: 'grid', gap: 12, justifyItems: 'start' }}>
        <div style={ui.h2}>{item.name} is not in use</div>
        <div style={ui.sub}>It is not on the count sheet or the Order pad. Its history is kept.</div>
        {editor && <Btn kind="primary" disabled={!!busy} onClick={useAgain}>{busy ? 'Saving…' : 'Bring it back'}</Btn>}
        {error && <Notice tone="bad">{error}</Notice>}
      </div>
    );
  }

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12 }}>
      {!editor && <div style={ui.lockline}>Only a login that can change Inventory can change this.</div>}
      {error && <Notice tone="bad">{error}</Notice>}
      {m.runningOut && (
        <Notice tone="warn" actions={locked ? null : [{ label: 'Order it again', onClick: useAgain, disabled: !!busy }]}>
          Running out: it is not ordered any more. It stays on the count until it reaches zero, then archives itself.
        </Notice>
      )}

      <div style={ui.card}>
        <h2 style={ui.h2}>{m.made ? 'Where it comes from' : 'How you buy it'}</h2>
        <div style={grid}>
          <Field label="Supplier">
            {m.supplierChoices.length ? (
              <select aria-label="Supplier" value={usedId || ''} disabled={locked || !!busy} onChange={(e) => pickSupplier(e.target.value)} style={ui.input}>
                {!usedId && <option value="">Pick a supplier</option>}
                {m.supplierChoices.map((c) => <option key={c.id} value={c.id}>{supplierName(c)}{c.cannotOrder ? ' (ordering is off)' : ''}</option>)}
              </select>
            ) : (
              <div style={fact}>
                {m.made ? <span style={none}>Made here: its cost comes from its recipe</span>
                  : typeof onTab === 'function' && !locked ? <Btn kind="soft" onClick={() => onTab('suppliers')}>Add a supplier</Btn> : <span style={none}>No supplier yet</span>}
              </div>
            )}
            {tick('supplier')}
          </Field>
          <Field label="Price" hint={used ? [used.pack_description ? `for ${used.pack_description}${used.price_includes_tax ? ` ${tw.incTax}` : ''}` : '', packPrice(paid.unitPrice, m.countPack, currency)].filter(Boolean).join(', ') : null}>
            {used ? <CellInput value={paid.price} width={130} places={2} ariaLabel="Price" disabled={locked || busy === 'price'} onCommit={commitPrice} /> : <div style={{ ...fact, ...none }}>No price yet</div>}
          </Field>
          <Field label="Cost" hint="What one is worth in the stock value.">
            <div style={fact}>{m.costUnit != null ? packPrice(m.costUnit, m.countPack, currency) : <span style={none}>None yet</span>}</div>
          </Field>
          <Field label="Last paid" hint="On the last invoice or delivery posted.">
            <div style={fact}>{m.lastPaid ? lastPaidWords(m.lastPaid, currency, tz) : <span style={none}>None yet</span>}</div>
          </Field>
          <Field label="Purchased or made" hint={m.made ? 'Made here from other items. Its recipe is on the Recipe tab.' : 'Bought from a supplier.'}>
            <select aria-label="Purchased or made" value={m.made ? 'MADE' : 'PURCHASED'} disabled={locked || !!busy} style={ui.input}
              onChange={(e) => how('kind', { kind: e.target.value }, e.target.value === 'MADE' ? `${item.name} is made here now.` : `${item.name} is purchased now.`)}>
              {KIND_CHOICES.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
            </select>
            {tick('kind')}
          </Field>
        </div>
      </div>

      <div style={ui.card}>
        <h2 style={ui.h2}>In use</h2>
        <div style={grid}>
          <Field label="Area" hint={oldPlace || null}>
            {areas && !areas.length ? (
              <div style={fact}>{sc.canOpen?.('stock-areas') ? <Btn kind="soft" onClick={() => sc.go('stock-areas')}>Set up stock areas</Btn> : <span style={none}>No stock areas yet</span>}</div>
            ) : (
              <select aria-label="Area" value={m.areaId || ''} disabled={locked || !!busy || !areas} onChange={(e) => pickArea(e.target.value)} style={ui.input}>
                <option value="">No area</option>
                {(areas || (m.areaId ? [{ id: m.areaId, name: m.areaName || 'This area' }] : [])).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            )}
            {held > 0 && !locked && (
              <label style={tickRow}><input type="checkbox" style={box} checked={moveToo} onChange={(e) => setMoveToo(e.target.checked)} />
                Move the {packQtyWords(toPackQty(held, m.countPack), m.countPack, item.base_unit)} there too when you change it</label>
            )}
            {tick('area')}
          </Field>
          <div>
            <label style={tickRow}><input type="checkbox" style={box} checked={m.countedHere} disabled={locked || !!busy}
              onChange={(e) => patch('counted', { counted_here: e.target.checked }, e.target.checked ? 'Tracked: counted, and taken off as it is used.' : 'Not tracked any more.')} /> Track this item{tick('counted')}</label>
            <div style={{ ...ui.sub, fontSize: 15 }}>It is counted, and comes off the stock as it is used.</div>
          </div>
          <div>
            <label style={tickRow}><input type="checkbox" style={box} checked={m.sellable} disabled={locked || !!busy}
              onChange={(e) => how('sellable', { is_sellable: e.target.checked }, e.target.checked ? 'Sold directly: yes.' : 'Sold directly: no.')} /> Sold directly{tick('sellable')}</label>
            <div style={{ ...ui.sub, fontSize: 15 }}>It is also sold just as it is, so it is a menu item too.</div>
          </div>
          <div>
            <div style={{ ...ui.row, flexWrap: 'wrap' }}>
              <label style={tickRow}><input type="checkbox" style={box} checked={paused} disabled={locked || !!busy} onChange={(e) => pause({ paused: e.target.checked })} /> Paused{tick('paused')}</label>
              <Popover label={paused && until ? pauseWords({ until }).replace(/^Paused /, '') : 'Dates'} small={false} disabled={locked || !!busy} width={300} ariaLabel="Pause dates">
                {(close) => <PauseDays from={m.paused ? m.pausedFrom : item.paused_from} until={until} paused={paused} onSave={async (v) => { if ((await pause(v)) === true) close(); }} />}
              </Popover>
              {paused && <Pill tone="warn">{pauseWords({ until })}</Pill>}
            </div>
            <div style={{ ...ui.sub, fontSize: 15 }}>Not ordered for now. It is still counted.</div>
          </div>
        </div>
        {!locked && !m.runningOut && (
          <div style={{ marginTop: 14, ...ui.row, flexWrap: 'wrap' }}>
            <Btn disabled={!!busy} onClick={stopOrdering}>Stop ordering, run out</Btn>
            <span style={{ ...ui.sub, flex: '1 1 260px' }}>For an item you are done with: no more orders, counted until it reaches zero, then it archives itself.</span>
          </div>
        )}
      </div>

      <div style={ui.card}>
        <h2 style={ui.h2}>Stock</h2>
        {draft && <StockTab full draft={draft} locId={siteId} itemId={item.id} locked={locked} parByDaySet={hasParByDay(row)} onChanged={() => reload?.()} showToast={showToast} areas={areas} holdings={holdings} currency={currency} />}
      </div>
    </div>
  );
}

/** The days of a pause: From (empty: from now) and Until (empty: until you unpause). */
function PauseDays({ from: from0, until: until0, paused, onSave }) {
  const [from, setFrom] = useState(from0 || '');
  const [until, setUntil] = useState(until0 || '');
  const [busy, setBusy] = useState(false);
  const bad = !!from && !!until && until < from;
  const save = async (on) => { setBusy(true); await onSave(on ? { paused: true, from: from || null, until: until || null } : { paused: false }); setBusy(false); };
  return (
    <div>
      <Field label="From" hint="Empty = from now."><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" style={ui.input} /></Field>
      <Field label="Until" hint="Empty = until you unpause."><input type="date" value={until} onChange={(e) => setUntil(e.target.value)} aria-label="Until" style={ui.input} /></Field>
      {bad && <div style={{ ...ui.err, marginBottom: 8 }}>Until must be on or after From.</div>}
      <div style={{ ...ui.row, justifyContent: 'flex-end' }}>
        {paused && <Btn onClick={() => save(false)} disabled={busy}>Unpause</Btn>}
        <Btn kind="primary" onClick={() => save(true)} disabled={busy || bad}>{busy ? 'Saving…' : 'Pause'}</Btn>
      </div>
    </div>
  );
}
