/**
 * BatchesSite: the one site Batches screen (Produce, Batches), today's src/backoffice/sections/
 * Batches.jsx moved here whole in multi site stock Drop 2 (v5.11.93). Batches.jsx is the router: one site,
 * the only one or the one picked, is this screen inside the site tools; All sites is the Batch and prep grid.
 *
 * Production runs: produce a made here stock item from its PREP recipe: pick the recipe, enter the
 * actual output, and the batch consumes the component stock and adds the made item to stock at real
 * production cost (posted to the ledger). Shows planned against actual yield and keeps the full batch
 * history (lot, expiry) for traceability.
 *
 * src/lib/stock/oneSiteIdentityBatches.test.js proves this is main's text byte for byte (sha256 from
 * the first import line) once the path and name edits are undone.
 */

import { useState, useEffect, useMemo, useCallback } from 'react';
import { useStore } from '../../../store';
import { getActiveLocationSync, getLocationId , isMock, supabase } from '../../../lib/supabase';
import { getLocationConfig, buildScheduleCtx } from '../../../lib/locationTime';
import { useSiteMoney } from '../stock/useSiteCurrency';
import { fmtVenueDate, fmtVenueDateTime, fmtYmd } from '../../../lib/venueDate';
import { buildCostingCtx } from '../../../lib/stock/recipes';
import { fetchRecipes } from '../../../lib/stock/recipes';
import { fetchInventoryItems, fetchUsageByWeekday } from '../../../lib/stock/data';
import { planBatch, produceBatch, fetchBatches , ensureTodaysPlannedBatches, completePlannedBatch } from '../../../lib/stock/production';
import { PageHeader, PrimaryBtn, ReportTable, Tag } from '../reports/reportKit';
import { Money } from '../stock/SiteMoney';
import StepsButton from '../../../components/StepsButton';
import BatchLabels from './BatchLabels';
import { blockedByHow, howNote, madeHereWords, SET_HERE_LABEL, TO_ORDER_TAG, TO_ORDER_QUEUE, isToMake as toMakeHere, queueBlocked, neededHere } from '../../../lib/stock/batchHowRules';

const field = { width: '100%', background: 'var(--bg2)', color: 'var(--t1)', border: '1px solid var(--bdr)', borderRadius: 6, padding: '8px 10px', fontSize:16, outline: 'none', boxSizing: 'border-box' };
const lbl = { display: 'block', fontSize:15, fontWeight: 700, color: 'var(--t3)', marginBottom: 5 };

// v5.11.89 (multi site stock Drop 1): siteId is the picker's site (always the signed in venue for a one
// site company). All three reads and every production call name it, so a batch completed with the
// picker on another site is found and posted THERE (completePlannedBatch read the signed in venue).
// loadHow (from BatchesSiteHow.jsx, for a company with one site or many): reads how this site gets each made
// item, so New batch and the queue say a made to order item cannot be batched here, before anything is
// pressed. howWho ({ canChange, editors }) says who can change it; onSetMadeHere(siteId, recipe) sets it
// back to Made here (the Set to Made here button, for those who can), so a kitchen is never stuck on a
// made to order item: a one site company has no other screen for How. Left out, the screen is exactly
// what it was. Every company is guarded where it counts: lib/stock/production.js refuses the batch (gap C).
export default function BatchesSite({ siteId = null, loadHow = null, howWho = null, onSetMadeHere = null } = {}) {
  const [labelFor, setLabelFor] = useState(null);   // 5.12.318: the done batch whose label is being printed
  // 5.12.57: this site's money (its own currency, not the signed in venue's), in place of the imports.
  const { money, currencySymbol, code: cur } = useSiteMoney(siteId);
  // v5.5.931 — "needed today" suggestion inputs
  const [needed, setNeeded] = useState([]);
  const [queueTab, setQueueTab] = useState('todo');   // todo | done | all
  const [queueQ, setQueueQ] = useState('');
  const [queue, setQueue] = useState([]);
  const [completing, setCompleting] = useState(null);   // batch being completed → qty prompt
  const [actualIn, setActualIn] = useState('');
  // v5.11.64 — the venue's calendar day, so "To make" and the "today" label never read the
  // device clock (the old toISOString() was UTC, a third clock again).
  const [todayYmd, setTodayYmd] = useState(buildScheduleCtx(null).ymd);
  const [venueTz, setVenueTz] = useState(null);   // v5.11.65: every date on this screen is the venue's, in words
  const loadQueue = async () => {
    const loc = siteId || getActiveLocationSync() || await getLocationId().catch(() => null);
    if (!loc) return;
    try { const tz = (await getLocationConfig(loc))?.timezone || null; setVenueTz(tz); setTodayYmd(buildScheduleCtx(tz).ymd); } catch { /* London default stands */ }
    await ensureTodaysPlannedBatches(loc);              // the schedule BUILDS the batches
    const { data } = await fetchBatches(loc, 300);
    setQueue(data || []);
  };
  // eslint-disable-next-line react-hooks/set-state-in-effect, react-hooks/exhaustive-deps
  useEffect(() => { loadQueue(); }, []);
  const doComplete = async () => {
    if (!completing || !(Number(actualIn) > 0)) return;
    const loc = siteId || getActiveLocationSync() || await getLocationId().catch(() => null);
    const { error } = await completePlannedBatch(completing.id, Number(actualIn), loc);
    // 5.12.308: somebody else recorded it first: say who, and read the queue again
    if (error?.code === 'ALREADY_MADE') { showToast?.(error.message, 'error'); setCompleting(null); setActualIn(''); loadQueue(); return; }
    if (error) { showToast?.(error.message, 'error'); return; }
    showToast?.(`Made ${actualIn} ${completing.outputUnit}, stock updated`, 'success');
    setCompleting(null); setActualIn(''); loadQueue();
  };

  const r1 = (v) => Math.round(Number(v) * 10) / 10;
  useEffect(() => {
    (async () => {
      const loc = siteId || getActiveLocationSync() || await getLocationId().catch(() => null);
      if (!loc || isMock || !supabase) return;
      // v5.7.24 — the plan preview's "today" is the VENUE's weekday (project
      // invariant), matching ensureTodaysPlannedBatches since v5.7.22.
      const dow = buildScheduleCtx((await getLocationConfig(loc))?.timezone).isoDay % 7;
      const [{ data: its }, { data: scheds }, prof] = await Promise.all([
        fetchInventoryItems(loc),
        supabase.from('prep_schedule').select('output_item_id, qty, unit, days_of_week, active').eq('location_id', loc).eq('active', true),
        // v5.11.79: every item's weekday shape, read in pages of 1,000 (the raw read was cut at 1,000 rows)
        fetchUsageByWeekday(8, loc).then(r => r.data || {}),
      ]);
      const profByItem = prof;
      const made = (its || []).filter(i => i.kind === 'MADE' && !i.archivedAt);
      const DAYS = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
      const out = [];
      for (const item of made) {
        const p = profByItem[item.id];
        const myScheds = (scheds || []).filter(x => x.output_item_id === item.id);
        const cookDays = new Set(myScheds.flatMap(x => (Array.isArray(x.days_of_week) && x.days_of_week.length) ? x.days_of_week : [0,1,2,3,4,5,6]));
        // horizon: today up to (exclusive) the NEXT scheduled cook day; no schedule = today only
        let span = 1;
        if (cookDays.size) { for (let d = 1; d <= 7; d++) { if (cookDays.has((dow + d) % 7)) { span = d; break; } } }
        let expected = 0;
        if (p) for (let d = 0; d < span; d++) expected += p[(dow + d) % 7] || 0;
        const scheduled = myScheds.filter(x => !Array.isArray(x.days_of_week) || !x.days_of_week.length || x.days_of_week.includes(dow))
          .reduce((sum, x) => sum + (Number(x.qty) || 0), 0);
        const onHand = Number(item.onHand) || 0;
        const topUp = Math.max(0, expected - onHand - scheduled);
        if (expected > 0 || scheduled > 0) out.push({
          item, onHand, scheduled, expected, topUp, unit: item.baseUnit,
          horizon: span === 1 ? 'end of today' : DAYS[(dow + span) % 7],
        });
      }
      out.sort((a, b) => b.topUp - a.topUp);
      setNeeded(out);
    })();
  }, [siteId]);

  const showToast = useStore(s => s.showToast);
  const [locId, setLocId] = useState(siteId || getActiveLocationSync());
  const [recipes, setRecipes] = useState([]);
  const [items, setItems] = useState([]);
  const [ctx, setCtx] = useState({ itemsById: {}, recipesByOutputItem: {} });
  const [batches, setBatches] = useState([]);
  const [loading, setLoading] = useState(true);
  const [recipeId, setRecipeId] = useState('');
  const [qty, setQty] = useState('');
  const [lot, setLot] = useState('');
  const [expiry, setExpiry] = useState('');
  const [busy, setBusy] = useState(false);
  const [modes, setModes] = useState({});   // site item id to bought | batches | to_order
  const [settingHere, setSettingHere] = useState(false);

  const reload = useCallback(async () => {
    const loc = locId || getActiveLocationSync() || await getLocationId().catch(() => null);
    if (loc && loc !== locId) setLocId(loc);
    const [{ data: recs }, { data: its }, c, { data: bs }] = await Promise.all([
      fetchRecipes(loc), fetchInventoryItems(loc), buildCostingCtx(loc), fetchBatches(loc),
    ]);
    const made = (recs || []).filter(r => r.recipeType !== 'MENU' && r.outputItemId);
    // how this site gets each made item is read BEFORE the recipes show, so New batch is never live
    // for a made to order item while the read is still on its way
    let m = null;
    if (typeof loadHow === 'function') {
      try { m = (await loadHow(loc, made.map(r => r.outputItemId))) || {}; } catch { m = {}; }
    }
    setRecipes(made);
    if (m) setModes(m);
    setItems(its || []); setCtx(c); setBatches(bs || []); setLoading(false);
  }, [locId, loadHow]);
  // eslint-disable-next-line react-hooks/set-state-in-effect, react-hooks/exhaustive-deps
  useEffect(() => { reload(); }, []);

  const itemName = useCallback((id) => items.find(i => i.id === id)?.name || '—', [items]);
  const recipe = useMemo(() => recipes.find(r => r.id === recipeId) || null, [recipes, recipeId]);
  const actualQty = qty === '' ? (recipe?.yieldQty ?? 0) : Number(qty);
  // made to order at this site: no batch can be logged (a sale takes the ingredients); bought in: allowed, one line
  const blocked = blockedByHow(recipe, modes);
  const how = howNote(recipe, modes, recipe ? itemName(recipe.outputItemId) : '', howWho || {});
  // gap C: Needed today never suggests making an item no batch can be logged for here
  const neededShown = useMemo(() => neededHere(needed, modes), [needed, modes]);

  // "To make" is today's plan and anything ahead. A plan from a past day that was never
  // completed is not today's work (a 9 Sep plan was sitting beside today's on 15 Oct); it
  // stays under All until it is completed or cancelled. Gap C: a plan of an item made to order
  // at this site can never be completed here, so it is not counted either; it stays under All
  // with its words (batchHowRules.isToMake, which reads the item through the recipe when the
  // plan has none of its own). It sits here, below the recipes and modes it reads.
  const isToMake = (b) => toMakeHere(b, todayYmd, modes, recipes);
  const toMakeCount = queue.filter(isToMake).length;
  const queueView = queue
    .filter(b => queueTab === 'all' ? true : queueTab === 'todo' ? isToMake(b) : b.status === 'COMPLETED')
    .filter(b => !queueQ.trim() || (b.outputName || '').toLowerCase().includes(queueQ.trim().toLowerCase()));

  const plan = useMemo(() => {
    if (!recipe) return null;
    try {
      return planBatch(
        { outputItemId: recipe.outputItemId, yieldQty: recipe.yieldQty, yieldUnit: recipe.yieldUnit, wastagePct: recipe.wastagePct },
        recipe.lines, actualQty, recipe.yieldUnit, ctx,
      );
    } catch (e) { return { error: e.message }; }
  }, [recipe, actualQty, ctx]);

  /* Batch history — flat, read-only. Columns match the previous table 1:1. */
  const batchCols = useMemo(() => [
    { key: 'date', label: 'Date', render: b => <span style={{ color: 'var(--t3)' }}>{fmtVenueDate(b.producedAt, venueTz) || '—'}</span> },
    { key: 'item', label: 'Item', render: b => <span style={{ color: 'var(--t1)', fontWeight: 500 }}>{b.outputName || itemName(b.outputItemId)}</span> },
    { key: 'output', label: 'Output', align: 'right', render: b => <span style={{ color: 'var(--t1)' }}>{b.actualQty != null ? `${b.actualQty} ${b.outputUnit}` : '—'}</span> },
    {
      key: 'planned', label: 'Planned', align: 'right',
      render: b => {
        const variance = b.plannedQty != null && b.actualQty != null && b.actualQty < b.plannedQty;
        return <span style={{ color: variance ? 'var(--red)' : 'var(--t3)' }}>{b.plannedQty != null ? `${b.plannedQty} ${b.outputUnit}` : '—'}</span>;
      },
    },
    { key: 'cost', label: 'Cost', align: 'right', render: b => <Money v={b.actualCost} code={cur} /> },
    { key: 'unitCost', label: 'Unit cost', align: 'right', render: b => <span style={{ color: 'var(--t3)' }}>{b.outputUnitCost == null ? '—' : currencySymbol() + Number(b.outputUnitCost).toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}</span> },
    { key: 'lot', label: 'Lot', render: b => <span style={{ color: 'var(--t3)' }}>{b.lotCode || ''}</span> },
    { key: 'expiry', label: 'Use-by', render: b => <span style={{ color: 'var(--t3)' }}>{b.expiryAt ? fmtYmd(String(b.expiryAt).slice(0, 10)) : ''}</span> },
    { key: 'status', label: 'Status', render: b => (b.status ? <Tag label={b.status} tone={b.status === 'COMPLETED' ? 'good' : 'neutral'} /> : null) },
    // 5.12.318: a label for any batch ever made, not only today's
    { key: 'label', label: 'Label', render: b => (b.status === 'COMPLETED' ? <button type="button" onClick={() => setLabelFor(b.id)} style={{ padding: '6px 12px', borderRadius: 8, background: 'transparent', border: '1px solid var(--bdr2)', color: 'var(--t1)', fontSize: 16, fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap' }}>Print label</button> : null) },
  ], [itemName, venueTz, cur, currencySymbol]);

  // a made to order item back to Made here at this site (the button beside the line), then read again
  const canSetHere = blocked && !!howWho?.canChange && typeof onSetMadeHere === 'function';
  const setHere = async () => {
    if (!recipe || !canSetHere || settingHere) return;
    setSettingHere(true);
    const loc = locId || getActiveLocationSync() || await getLocationId().catch(() => null);
    const r = await onSetMadeHere(loc, recipe);
    setSettingHere(false);
    if (!r?.ok) { showToast?.(r?.error?.message || 'Could not set it to Made here. Reload the page and try again.', 'error'); return; }
    showToast?.(madeHereWords(items.find(i => i.id === recipe.outputItemId)?.name || recipe.name), 'success');
    reload(); loadQueue();
  };

  const produce = async () => {
    if (!recipe) { showToast?.('Pick a recipe', 'error'); return; }
    if (blocked) { showToast?.(how?.words || 'This item is made to order here, so a batch cannot be logged.', 'error'); return; }
    if (!(actualQty > 0)) { showToast?.('Enter an output quantity', 'error'); return; }
    setBusy(true);
    const { error } = await produceBatch({ recipeId: recipe.id, actualQty, outputUnit: recipe.yieldUnit, lotCode: lot, expiryAt: expiry || null }, locId);
    setBusy(false);
    if (error) { showToast?.('Batch failed: ' + error.message, 'error'); return; }
    showToast?.(`Produced ${actualQty} ${recipe.yieldUnit} of ${itemName(recipe.outputItemId)}`, 'success');
    setQty(''); setLot(''); setExpiry('');
    await reload();
    loadQueue();   // 5.12.318: the batch just made shows under Done at once, with its label
  };

  return (
    <div style={{ height: '100%', overflowY: 'auto', background: 'var(--bg0)', padding: '28px 32px 48px', boxSizing: 'border-box' }}>
      <PageHeader
        title="Batches"
        subtitle="Make a prep item. It uses up the ingredients and adds the made item to stock at what it cost to make."
      />

      {/* ── THE BATCH QUEUE (v5.5.933) — the schedule builds these; completing one
          moves the stock. Filters so a kitchen with many cooks can find theirs. */}
      <div style={{ border: '1px solid var(--bdr)', borderRadius: 12, padding: '14px 18px', margin: '14px 0', background: 'var(--bg1)' }}>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10 }}>
          {[['todo', 'To make'], ['done', 'Done'], ['all', 'All']].map(([t, l]) => (
            <button key={t} onClick={() => setQueueTab(t)} style={{ padding: '6px 13px', borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit', fontSize:16, fontWeight: queueTab === t ? 700 : 500,
              border: `1px solid ${queueTab === t ? 'var(--acc)' : 'var(--bdr)'}`, background: queueTab === t ? 'var(--acc-d, var(--bg2))' : 'transparent', color: queueTab === t ? 'var(--acc)' : 'var(--t3)' }}>
              {l}{t === 'todo' && toMakeCount > 0 ? ` (${toMakeCount})` : ''}
            </button>
          ))}
          <input value={queueQ} onChange={e => setQueueQ(e.target.value)} placeholder="Search batches…"
            style={{ marginLeft: 'auto', background: 'var(--bg2)', color: 'var(--t1)', border: '1px solid var(--bdr)', borderRadius: 8, padding: '7px 11px', fontSize:16, width: 190 }} />
        </div>
        {queueView.length === 0 && <div style={{ fontSize:16, color: 'var(--t3)', padding: '10px 0' }}>
          {queueTab === 'todo' ? 'Nothing to make right now. Planned batches show here on their day.' : 'Nothing here yet.'}</div>}
        {queueView.slice(0, 40).map(b => (
          <div key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--bdr)', fontSize:16 }}>
            <b style={{ color: 'var(--t1)', flex: 1 }}>{b.outputName || itemName(b.outputItemId)}</b>
            {b.status === 'PLANNED' && <StepsButton client={supabase} locationId={locId} recipeId={b.recipeId} title={b.outputName || itemName(b.outputItemId)} make={{ qty: b.plannedQty, unit: b.outputUnit }} />}
            <span style={{ color: 'var(--t3)', fontSize:15 }}>
              {b.status === 'PLANNED'
                ? `plan ${b.plannedQty ?? '—'} ${b.outputUnit}${b.dueTime ? ` · by ${String(b.dueTime).slice(0, 5)}` : ''}${b.plannedFor ? ` · ${b.plannedFor === todayYmd ? 'today' : fmtYmd(b.plannedFor, { weekday: true, year: false })}` : ''}`
                : `made ${b.actualQty ?? '—'} ${b.outputUnit} · ${fmtVenueDateTime(b.producedAt, venueTz, { year: false })}`}
            </span>
            {b.status === 'PLANNED' && queueBlocked(b, modes, recipes)
              ? <span style={{ color: 'var(--amb,#e8a020)', fontSize:15 }}>{TO_ORDER_QUEUE}</span>
              : b.status === 'PLANNED'
              ? (completing?.id === b.id
                ? (<span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <input autoFocus type="number" min="0" step="any" value={actualIn} onChange={e => setActualIn(e.target.value)} placeholder={String(b.plannedQty ?? '')}
                      style={{ width: 74, background: 'var(--bg2)', color: 'var(--t1)', border: '1px solid var(--acc)', borderRadius: 7, padding: '6px 8px', fontSize:16 }} />
                    <button onClick={doComplete} style={{ padding: '6px 12px', borderRadius: 7, background: 'var(--acc)', border: 0, color: '#0b0c10', fontSize:17, fontWeight: 700, cursor: 'pointer' }}>Done</button>
                    <button onClick={() => { setCompleting(null); setActualIn(''); }} style={{ padding: '6px 8px', borderRadius: 7, background: 'transparent', border: '1px solid var(--bdr)', color: 'var(--t3)', fontSize:16, cursor: 'pointer' }}>×</button>
                  </span>)
                : <button onClick={() => { setCompleting(b); setActualIn(String(b.plannedQty ?? '')); }}
                    style={{ padding: '6px 14px', borderRadius: 7, background: 'var(--bg2)', border: '1px solid var(--acc)', color: 'var(--acc)', fontSize:17, fontWeight: 700, cursor: 'pointer' }}>Complete…</button>)
              : (b.status === 'COMPLETED'
                ? <button type="button" onClick={() => setLabelFor(b.id)} style={{ padding: '6px 14px', borderRadius: 7, background: 'var(--bg2)', border: '1px solid var(--bdr2)', color: 'var(--t1)', fontSize: 17, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer' }}>Print label</button>
                : <Tag label="done" tone="good" />)}
          </div>
        ))}
      </div>

      {/* ── NEEDED TODAY (v5.5.931) — the plan + the top-up, from real data ─────────
          For each made-here item: what today's schedule says to make, PLUS a top-up when
          expected usage (weekday pattern, v5.5.926) up to the next scheduled cook exceeds
          what is on hand + planned. The exact "we make these on Mondays but sales might
          need more" ask. Suggestions only, producing stays a human decision. */}
      {neededShown.length > 0 && (
        <div style={{ border: '1px solid var(--acc)', borderRadius: 12, padding: '14px 18px', margin: '14px 0', background: 'var(--bg1)' }}>
          <div style={{ fontSize:15, fontWeight: 800, color: 'var(--t4)', marginBottom: 10 }}>NEEDED TODAY</div>
          {neededShown.map(n => (
            <div key={n.item.id} style={{ display: 'flex', alignItems: 'baseline', gap: 10, padding: '6px 0', borderBottom: '1px solid var(--bdr)', fontSize:16 }}>
              <b style={{ color: 'var(--t1)', flex: 1 }}>{n.item.name}</b>
              <span style={{ color: 'var(--t3)' }}>on hand {r1(n.onHand)}</span>
              {n.scheduled > 0 && <span style={{ color: 'var(--t3)' }}>· planned {r1(n.scheduled)}</span>}
              <span style={{ color: 'var(--t3)' }}>· expect to use {r1(n.expected)} by {n.horizon}</span>
              <b style={{ color: n.topUp > 0 ? 'var(--amb,#e8a020)' : 'var(--grn)' }}>
                {n.topUp > 0 ? `make ${r1(n.topUp)} ${n.unit}` : 'covered'}</b>
              {n.topUp > 0 && <StepsButton client={supabase} locationId={locId} recipeId={recipes.find((r) => r.outputItemId === n.item.id)?.id} title={n.item.name} make={{ qty: n.topUp, unit: n.unit }} />}
            </div>
          ))}
        </div>
      )}

      {/* New batch */}
      <div style={{ background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 12, padding: 18, marginBottom: 26 }}>
        <div style={{ fontSize:17, fontWeight: 700, color: 'var(--t1)', marginBottom: 14 }}>New batch</div>
        {recipes.length === 0 && !loading && (
          <div style={{ fontSize:16, color: 'var(--t3)' }}>No prep recipes yet. Make one in <b>Produce, Recipes</b> with the kind Batch or Prep. It makes an item you keep in stock.</div>
        )}
        {recipes.length > 0 && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr 1fr', gap: 14 }}>
              <div><label style={lbl}>Recipe</label>
                <select value={recipeId} onChange={e => { setRecipeId(e.target.value); setQty(''); }} style={field}>
                  <option value="">Choose what to make</option>
                  {/* v5.5.937: ONE name across the whole system — the STOCK ITEM'S. The prep
                      schedule, the queue, history and reports all say "Burger Patty"; this
                      dropdown said "100g Burger Patty → Burger Patty" (the recipe's internal
                      name). Item name first; the recipe name only when it differs, in
                      brackets, as detail, not as the identity. */}
                  {recipes.map(r => {
                    const item = itemName(r.outputItemId);
                    const showRecipe = r.name && item !== '—' && r.name.trim().toLowerCase() !== item.trim().toLowerCase();
                    return <option key={r.id} value={r.id}>{item !== '—' ? item : r.name}{showRecipe && item !== '—' ? ` (${r.name})` : ''}{blockedByHow(r, modes) ? TO_ORDER_TAG : ''}</option>;
                  })}
                </select>
              </div>
              <div><label style={lbl}>Output qty{recipe ? ` (${recipe.yieldUnit})` : ''}</label><input type="number" min="0" step="any" value={qty} onChange={e => setQty(e.target.value)} placeholder={recipe ? String(recipe.yieldQty) : ''} style={field} /></div>
              <div><label style={lbl}>Lot code</label><input value={lot} onChange={e => setLot(e.target.value)} style={field} placeholder="optional" /></div>
              <div><label style={lbl}>Use-by</label><input type="date" value={expiry} onChange={e => setExpiry(e.target.value)} style={field} /></div>
            </div>

            {recipe && (
              <div style={{ marginTop: 12 }}><StepsButton client={supabase} locationId={locId} recipeId={recipe.id} title={itemName(recipe.outputItemId) !== '—' ? itemName(recipe.outputItemId) : recipe.name} make={{ qty: Number(qty) > 0 ? Number(qty) : recipe.yieldQty, unit: recipe.yieldUnit }} /></div>
            )}
            {how && (
              <div role="status" style={{ marginTop: 12, fontSize:16, color: how.tone === 'warn' ? 'var(--amb,#e8a020)' : 'var(--t3)' }}>{how.words}</div>
            )}
            {canSetHere && (
              <button type="button" onClick={setHere} disabled={settingHere}
                style={{ marginTop: 10, minHeight: 48, padding: '10px 18px', borderRadius: 8, background: 'var(--bg2)', border: '1px solid var(--bdr)', color: 'var(--t1)', fontSize: 17, fontWeight: 700, fontFamily: 'inherit', cursor: settingHere ? 'default' : 'pointer' }}>
                {settingHere ? 'Saving…' : SET_HERE_LABEL}
              </button>
            )}

            {recipe && plan && !plan.error && !blocked && (
              <div style={{ marginTop: 16, background: 'var(--bg2)', border: '1px solid var(--bdr)', borderRadius: 9, padding: 14 }}>
                <div style={{ display: 'flex', gap: 26, marginBottom: 10, flexWrap: 'wrap' }}>
                  <Stat label="Batch cost" value={money(plan.totalCost)} />
                  <Stat label={`Cost / ${recipe.yieldUnit}`} value={currencySymbol() + plan.outputUnitCost.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')} />
                  <Stat label="vs planned yield" value={`${actualQty} / ${recipe.yieldQty} ${recipe.yieldUnit}`} color={actualQty < recipe.yieldQty ? 'var(--red)' : 'var(--t1)'} />
                </div>
                <div style={{ fontSize:15, fontWeight: 700, color: 'var(--t3)', marginBottom: 6 }}>Will consume</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {plan.consume.map(c => (
                    <div key={c.itemId} style={{ display: 'flex', justifyContent: 'space-between', fontSize:16, color: 'var(--t2)' }}>
                      <span>{itemName(c.itemId)}</span>
                      <span>{c.qtyBase.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')} {ctx.itemsById[c.itemId]?.baseUnit} · {money(c.qtyBase * c.unitCost)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {plan?.error && <div style={{ marginTop: 12, fontSize:15, color: 'var(--red)' }}>{plan.error}</div>}

            <div style={{ marginTop: 16 }}>
              <PrimaryBtn onClick={produce} disabled={busy || !recipe || !(actualQty > 0) || blocked}>
                {busy ? 'Producing…' : 'Produce batch'}
              </PrimaryBtn>
            </div>
          </>
        )}
      </div>

      {labelFor && <BatchLabels siteId={locId} startBatchId={labelFor} onClose={() => setLabelFor(null)} />}

      {/* History */}
      <div style={{ fontSize:17, fontWeight: 700, color: 'var(--t1)', marginBottom: 10 }}>Batch history</div>
      <div>
        <ReportTable
          columns={batchCols}
          rows={batches}
          empty={loading ? 'Loading…' : 'No batches produced yet.'}
        />
      </div>
    </div>
  );
}

function Stat({ label, value, color }) {
  return <div><div style={{ fontSize:15, color: 'var(--t3)' }}>{label}</div><div style={{ fontSize: 17, fontWeight: 700, color: color || 'var(--t1)' }}>{value}</div></div>;
}
