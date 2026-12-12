/**
 * The Prep list of one site (multi site stock Drop 2, v5.11.93, design 2.7, map 4.6, contract 3.3).
 *
 * Today's suggested amounts, through recipes, less what is on the shelf (stock_prep_list: made
 * items whose how at this site is Made here, for the venue's business day). The kitchen ticks each
 * one Done with a quantity; the tick records who and when (stock_prep_tick, need site_facts) and
 * never moves a stock number. Today's ticks can be undone (stock_prep_untick).
 *
 * A database without Drop 2 yet answers NEEDS_UPDATE: the list then falls back to the Batches.jsx
 * "needed today" rule in the browser (lib/stock/prepList.js prepRows, the same figures as today's
 * screen) and says that ticks need the database update.
 *
 * v5.12.293 (the stock forecast flow, steps 4 and 5): with the database file 20270122a the list
 * is the PREP PLAN (stock_prep_plan): what to make today and on each of the next 7 days, from the
 * sales forecast through the recipes, in whole batches, made ahead where the item needs it and
 * never more than it keeps for. A person can change any day's amount (it sticks and says who), and
 * set how the site preps an item (days made ahead, prep days). A red line says what will run out.
 * Without that file the list is today's, exactly as before.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../store';
import { isMock, supabase } from '../../../lib/supabase';
import { getLocationConfig, getVenueClock, buildScheduleCtx } from '../../../lib/locationTime';
import { fmtYmd } from '../../../lib/venueDate';
import { stockApi } from '../../../lib/stock/stockApi';
import { fetchInventoryItems, fetchUsageByWeekday } from '../../../lib/stock/data';
import { fetchBatches } from '../../../lib/stock/production';
import { NEEDS_UPDATE } from '../../../lib/stock/saveRules';
import {
  PREP_COLUMNS, PREP_SUB, defaultTickQty, makeWords, prepFromServer, prepRows, prepTitle, r1, rowState, tickWords,
} from '../../../lib/stock/prepList';
import {
  WEEK_DAYS, boxToQty, boxUnit, boxValue, canChange, changedWords, dayHead, dayName, findRows, hasBatch, isAhead, lastsWords, leadDaysToSave, makeParts,
  onDay, planFromServer, prepDaysToSave, readyWords, ruleWords, sortRows, todayRow, unitsWords, warnWords,
} from '../../../lib/stock/prepPlan';
import { fmtVenueTime } from '../../../lib/venueDate';
import { useStockScope } from '../../StockScope';
import { Btn, Pill, Sheet, Modal, Field, Notice, TableWrap, Th, Td, TabBar, ErrorLine, EmptyLine, uiSv as ui } from '../stock/stockUi';

const PLAN_SUB = 'What to make each day, from the sales forecast and your recipes, less what is on hand. Change any amount.';
const warnLine = { fontSize: 15, color: 'var(--red)', fontWeight: 600, marginTop: 4, whiteSpace: 'normal' };
const smallLine = { fontSize: 15, color: 'var(--t3)', marginTop: 3, whiteSpace: 'normal' };
const cellBtn = { display: 'block', width: '100%', minHeight: 48, padding: '6px 8px', background: 'transparent', border: '1px solid var(--bdr)', borderRadius: 10, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--t1)', textAlign: 'right', whiteSpace: 'nowrap', fontSize: 17 };
const dayBtn = (on) => ({ minHeight: 48, minWidth: 64, padding: '0 12px', borderRadius: 10, cursor: 'pointer', fontFamily: 'inherit', fontSize: 17, fontWeight: 600, border: on ? '1px solid var(--acc)' : '1px solid var(--bdr2)', background: on ? 'var(--acc-d)' : 'transparent', color: on ? 'var(--acc)' : 'var(--t2)' });

const qtyBox = { ...ui.input, width: 74, padding: '5px 8px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' };
const tickLine = { display: 'flex', gap: 6, alignItems: 'center', fontSize:15, color: 'var(--t3)', marginTop: 4, whiteSpace: 'nowrap' };
const undoBtn = { background: 'none', border: 'none', color: 'var(--t3)', cursor: 'pointer', fontSize:17, fontWeight: 700, fontFamily: 'inherit', padding: '0 4px', lineHeight: 1 };

/** Today's rule in the browser, for a database without stock_prep_list yet (ticks off). */
async function fallbackRows(siteId) {
  if (isMock || !supabase) return { rows: [], ymd: null, tz: null, error: null };
  const cfg = await getLocationConfig(siteId).catch(() => null);
  const ctx = buildScheduleCtx(cfg?.timezone || null);
  const dow = ctx.isoDay % 7;
  const [its, scheds, usage, bs] = await Promise.all([
    fetchInventoryItems(siteId),
    supabase.from('prep_schedule').select('output_item_id, qty, unit, days_of_week, active').eq('location_id', siteId).eq('active', true),
    fetchUsageByWeekday(8, siteId).then((r) => r.data || {}),
    fetchBatches(siteId, 300),
  ]);
  const error = its.error || scheds.error || bs.error || null;
  const rows = prepRows({ items: its.data || [], schedules: scheds.data || [], usageByItem: usage, batches: bs.data || [], ticks: [], dow, todayYmd: ctx.ymd });
  return { rows, ymd: ctx.ymd, tz: cfg?.timezone || null, error };
}

export default function PrepList({ siteId, onClose }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  const toast = useCallback((words, type = 'success') => { try { showToast?.(words, type); } catch { /* a toast never breaks a save */ } }, [showToast]);
  const siteName = sc.siteName(siteId);

  const [state, setState] = useState({ loading: true, rows: [], businessDay: null, error: null, fallback: false, plan: null });
  const [view, setView] = useState('today');   // the prep plan: today | week
  const [find, setFind] = useState('');
  const [from, setFrom] = useState('');        // '' = today; a later day (yyyy-mm-dd) looks ahead (v5.12.294)
  const [edit, setEdit] = useState(null);      // { row, k, typed }: one day's amount being changed
  const [setup, setSetup] = useState(null);    // { row, lead, days }: how the site preps one item
  const [saving, setSaving] = useState(false);
  const [tz, setTz] = useState(null);
  const [qty, setQty] = useState({});       // typed Done amounts by recipe id
  const [busy, setBusy] = useState(null);   // the recipe id or tick id being saved

  useEffect(() => {
    let live = true;
    getVenueClock(siteId).then((c) => { if (live) setTz(c?.timezone || null); }).catch(() => { /* London below */ });
    return () => { live = false; };
  }, [siteId]);

  const load = useCallback(async () => {
    // the prep plan first (20270122a); a database without it shows today's list as before
    const p = await stockApi.prepPlan(siteId, 7, from || null);
    // a later first day needs 20270123a: say so, never fall back to today's list for another week
    if (from && p.error) return { loading: false, rows: [], businessDay: null, error: p.error, fallback: false, plan: null, aheadFailed: true };
    if (!p.error) {
      const plan = planFromServer(p.data);
      return { loading: false, rows: [], businessDay: plan.businessDay, error: null, fallback: false, plan };
    }
    if (!p.needsUpdate) return { loading: false, rows: [], businessDay: null, error: p.error, fallback: false, plan: null };
    const r = await stockApi.prepList(siteId);
    if (!r.error) {
      const out = prepFromServer(r.data);
      return { loading: false, rows: out.rows, businessDay: out.business_day, error: null, fallback: false, plan: null };
    }
    if (!r.needsUpdate) return { loading: false, rows: [], businessDay: null, error: r.error, fallback: false, plan: null };
    const fb = await fallbackRows(siteId);
    return { loading: false, rows: fb.rows, businessDay: fb.ymd, error: fb.error, fallback: true, plan: null };
  }, [siteId, from]);

  useEffect(() => {
    let live = true;
    load().then((next) => { if (live) setState(next); });
    return () => { live = false; };
  }, [load]);

  const reload = async () => { const next = await load(); setState(next); };

  const tick = async (row) => {
    const typed = qty[row.recipe_id];
    const amount = Number(typed == null || typed === '' ? defaultTickQty(row) : typed);
    if (!(amount > 0)) { toast('Type how much was made.', 'error'); return; }
    setBusy(row.recipe_id);
    const r = await stockApi.prepTick(siteId, row.recipe_id, amount);
    setBusy(null);
    if (r.error) { toast(r.error.message || String(r.error), 'error'); return; }
    setQty((q) => { const next = { ...q }; delete next[row.recipe_id]; return next; });
    toast(`Done ${r1(amount)}${row.unit ? ` ${row.unit}` : ''} of ${row.name}.`);
    await reload();
  };

  const untick = async (t) => {
    setBusy(t.id);
    const r = await stockApi.prepUntick(t.id);
    setBusy(null);
    if (r.error) { toast(r.error.message || String(r.error), 'error'); return; }
    await reload();
  };

  const dayWords = state.businessDay ? fmtYmd(state.businessDay, { weekday: true }) : '';

  // ── the prep plan (v5.12.293) ──
  const plan = state.plan;
  const pRows = useMemo(() => findRows(sortRows(plan?.rows), find), [plan, find]);

  const saveDay = async (qty) => {
    if (!edit) return;
    const day = plan.days.find((d) => d.k === edit.k)?.day;
    setSaving(true);
    const r = await stockApi.prepPlanSet(siteId, edit.row.recipeId, day, qty);
    setSaving(false);
    if (r.error) { toast(r.error.message || String(r.error), 'error'); return; }
    toast(qty == null ? `${edit.row.name}: back to the suggested amount.` : `${edit.row.name}: make ${unitsWords(qty, edit.row)} ${onDay(edit.k, plan.days)}.`);
    setEdit(null);
    await reload();
  };
  const saveTyped = () => {
    const qty = boxToQty(edit.typed, edit.row);
    if (qty == null) { toast('Type an amount of 0 or more.', 'error'); return; }
    saveDay(qty);
  };
  const saveSetup = async () => {
    const lead = leadDaysToSave(setup.lead);
    if (lead == null) { toast('Days made ahead must be a whole number from 0 to 14.', 'error'); return; }
    setSaving(true);
    const r = await stockApi.prepRuleSave(siteId, setup.row.recipeId, lead, prepDaysToSave(setup.days));
    setSaving(false);
    if (r.error) { toast(r.error.message || String(r.error), 'error'); return; }
    toast(`${setup.row.name}: saved.`);
    setSetup(null);
    await reload();
  };
  const openSetup = (row) => setSetup({ row, lead: String(row.leadDays || 0), days: row.prepDays || [] });
  const openEdit = (row, k) => setEdit({ row, k, typed: boxValue(row.make[k], row) });

  if (state.aheadFailed) {
    return (
      <Sheet title={prepTitle(siteName)} sub={PLAN_SUB} onClose={onClose} width={860}>
        <ErrorLine error={state.error} />
        <div style={{ marginTop: 12 }}><Btn kind="primary" onClick={() => setFrom('')}>Back to today</Btn></div>
      </Sheet>
    );
  }

  if (plan) {
    const typedQty = edit ? boxToQty(edit.typed, edit.row) : null;
    const ahead = isAhead(plan);
    const shown = ahead ? 'week' : view;   // a later week has no Today
    return (
      <Sheet title={prepTitle(siteName)} sub={PLAN_SUB} onClose={onClose} width={1360}>
        {!ahead && <TabBar tabs={[{ id: 'today', label: 'Today' }, { id: 'week', label: 'Next 7 days' }]} value={view} onChange={setView} />}
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', margin: '12px 0' }}>
          <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search items made here" aria-label="Search items made here" style={{ ...ui.input, maxWidth: 420, flex: '1 1 260px' }} />
          <label style={{ display: 'inline-flex', gap: 8, alignItems: 'center', fontSize: 17, color: 'var(--t2)' }}>
            Start from
            <input type="date" value={from || plan.businessDay || ''} min={plan.businessDay || undefined} aria-label="Start the plan from"
              onChange={(e) => { const v = e.target.value; if (v) setFrom(v === plan.businessDay ? '' : v); }} style={{ ...ui.input, width: 190 }} />
          </label>
          {ahead && <Btn small onClick={() => setFrom('')}>Back to today</Btn>}
        </div>
        {ahead && (
          <div style={{ marginBottom: 12 }}>
            <Notice tone="info">Looking ahead: 7 days from {dayName(0, plan.days)}. It uses what is on hand now. Amounts can be changed once a day is within the next 2 weeks.</Notice>
          </div>
        )}
        {pRows.length === 0 && (
          <EmptyLine>{find.trim() ? 'No item made here has that name.' : `Nothing to make in ${ahead ? 'those' : 'the next'} 7 days. Items made here show once the sales forecast needs them. To look at a later week, change Start from.`}</EmptyLine>
        )}
        {pRows.length > 0 && shown === 'today' && (
          <TableWrap minWidth={820}>
            <thead><tr><Th>Item</Th><Th right>On hand</Th><Th right>Use today</Th><Th right>Make today</Th><Th>Done</Th></tr></thead>
            <tbody>
              {pRows.map((row) => {
                const t = todayRow(row);
                const st = rowState(t);
                const parts = makeParts(row.make[0], row);
                const warn = warnWords(row, plan.days);
                return (
                  <tr key={row.recipeId}>
                    <Td strong>
                      {row.name}
                      {warn ? <div style={warnLine}>{warn}</div> : (lastsWords(row, plan.days) && <div style={smallLine}>{lastsWords(row, plan.days)}</div>)}
                    </Td>
                    <Td num>{unitsWords(row.onHand, row)}</Td>
                    <Td num>{unitsWords(row.need[0], row)}</Td>
                    <Td num>
                      {parts.main
                        ? <><b style={{ color: st === 'done' ? 'var(--acc)' : 'var(--amber, #F5A623)' }}>{parts.main}</b>{parts.sub && <div style={smallLine}>{parts.sub}</div>}</>
                        : <span style={{ color: 'var(--acc)', fontWeight: 700 }}>covered</span>}
                      {readyWords(0, row, plan.days) && parts.main && <div style={smallLine}>{readyWords(0, row, plan.days)}</div>}
                      {changedWords(row, 0) && <div style={smallLine}>{changedWords(row, 0)}</div>}
                    </Td>
                    <Td>
                      {st === 'done' && <Pill tone="good">Done</Pill>}
                      {st === 'open' && (
                        <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                          <input type="text" inputMode="decimal" aria-label={`Made of ${row.name}`} style={qtyBox}
                            value={qty[row.recipeId] ?? defaultTickQty(t)}
                            onChange={(e) => setQty((q) => ({ ...q, [row.recipeId]: e.target.value }))}
                            disabled={busy === row.recipeId} />
                          <span style={{ fontSize:15, color: 'var(--t3)' }}>{row.unit}</span>
                          <Btn small kind="primary" disabled={busy === row.recipeId} onClick={() => tick(t)}>{busy === row.recipeId ? 'Saving…' : 'Done'}</Btn>
                        </span>
                      )}
                      {row.ticks.map((tk) => (
                        <div key={tk.id || `${tk.at}-${tk.qty}`} style={tickLine}>
                          <span>{tickWords(tk, row.unit, tz)}</span>
                          {tk.id && (
                            <button type="button" style={undoBtn} aria-label={`Undo ${tickWords(tk, row.unit, tz)}`} title="Undo this tick"
                              disabled={busy === tk.id} onClick={() => untick(tk)}>x</button>
                          )}
                        </div>
                      ))}
                    </Td>
                  </tr>
                );
              })}
            </tbody>
          </TableWrap>
        )}
        {pRows.length > 0 && shown === 'week' && (
          <TableWrap minWidth={1240}>
            <thead><tr><Th>Item</Th><Th right>On hand</Th>{plan.days.map((d) => <Th key={d.k} right>{d.rel === 0 ? 'Today' : dayHead(d)}</Th>)}</tr></thead>
            <tbody>
              {pRows.map((row) => {
                const warn = warnWords(row, plan.days);
                return (
                  <tr key={row.recipeId}>
                    <Td strong>
                      <div style={{ maxWidth: 250, whiteSpace: 'normal' }}>{row.name}</div>
                      <div style={{ ...smallLine, maxWidth: 250 }}>{ruleWords(row)} <Btn kind="link" small onClick={() => openSetup(row)}>Set up</Btn></div>
                      {warn && <div style={{ ...warnLine, maxWidth: 250 }}>{warn}</div>}
                    </Td>
                    <Td num><span style={{ whiteSpace: 'nowrap' }}>{unitsWords(row.onHand, row)}</span></Td>
                    {plan.days.map((d) => {
                      const parts = makeParts(row.make[d.k], row);
                      const changed = changedWords(row, d.k);
                      const inside = (
                        <>
                          {parts.main ? <b>{parts.main}</b> : <span style={{ color: 'var(--t4)' }}>none</span>}
                          {parts.sub && <div style={{ fontSize: 15, color: 'var(--t3)' }}>{parts.sub}</div>}
                          {changed && <div style={{ fontSize: 15, color: 'var(--violet, #8B5CF6)' }}>changed</div>}
                          {row.short[d.k] > 0.0001 && <div style={{ fontSize: 15, color: 'var(--red)', fontWeight: 600 }}>short {unitsWords(row.short[d.k], row)}</div>}
                        </>
                      );
                      return (
                        <Td key={d.k} num>
                          {canChange(d) ? (
                            <button type="button" style={{ ...cellBtn, borderColor: changed ? 'var(--violet, #8B5CF6)' : 'var(--bdr)' }} onClick={() => openEdit(row, d.k)}
                              aria-label={`${row.name}, ${dayName(d.k, plan.days)}: ${parts.main || 'nothing to make'}. Change`} title={changed || 'Change this amount'}>
                              {inside}
                            </button>
                          ) : <div style={{ ...cellBtn, cursor: 'default', border: '1px solid transparent' }}>{inside}</div>}
                        </Td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </TableWrap>
        )}
        <div style={{ ...ui.sub, marginTop: 12 }}>A Done tick records who made it and when. It never changes what is on hand: making the batch on this screen does that.</div>

        {edit && (
          <Modal title={edit.row.name} sub={`Make ${onDay(edit.k, plan.days)}${readyWords(edit.k, edit.row, plan.days) ? `, ${readyWords(edit.k, edit.row, plan.days)}` : ''}`} onClose={() => setEdit(null)} width={480}
            footer={(
              <>
                {edit.row.changed[edit.k] && <Btn disabled={saving} onClick={() => saveDay(null)}>Back to suggested</Btn>}
                <Btn disabled={saving} onClick={() => setEdit(null)}>Cancel</Btn>
                <Btn kind="primary" disabled={saving} onClick={saveTyped}>{saving ? 'Saving…' : 'Save'}</Btn>
              </>
            )}>
            <div style={{ ...ui.sub, marginBottom: 14 }}>
              Suggested: <b>{makeParts(edit.row.suggested[edit.k], edit.row).main || 'nothing'}</b>
              {makeParts(edit.row.suggested[edit.k], edit.row).sub ? ` (${makeParts(edit.row.suggested[edit.k], edit.row).sub})` : ''}
            </div>
            <Field label="Make" hint={hasBatch(edit.row) && typedQty != null ? `That is ${unitsWords(typedQty, edit.row)}. One batch is ${unitsWords(edit.row.batch, edit.row)}.` : null}>
              <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}>
                <input type="text" inputMode="decimal" autoFocus value={edit.typed} onChange={(e) => setEdit((x) => ({ ...x, typed: e.target.value }))}
                  onKeyDown={(e) => { if (e.key === 'Enter') saveTyped(); }} aria-label="Amount to make" style={{ ...ui.input, width: 140, textAlign: 'right' }} />
                <span style={{ fontSize: 17, color: 'var(--t2)' }}>{boxUnit(edit.row)}</span>
              </span>
            </Field>
            {edit.row.changed[edit.k] && (
              <div style={ui.sub}>{changedWords(edit.row, edit.k)}{edit.row.changed[edit.k].at ? `, ${fmtYmd(String(edit.row.changed[edit.k].at).slice(0, 10))} ${fmtVenueTime(edit.row.changed[edit.k].at, tz)}` : ''}. It stays until someone changes it back.</div>
            )}
          </Modal>
        )}

        {setup && (
          <Modal title={setup.row.name} sub="How this site preps it" onClose={() => setSetup(null)} width={560}
            footer={(
              <>
                <Btn disabled={saving} onClick={() => setSetup(null)}>Cancel</Btn>
                <Btn kind="primary" disabled={saving} onClick={saveSetup}>{saving ? 'Saving…' : 'Save'}</Btn>
              </>
            )}>
            <Field label="Days made ahead" hint="0 = made the day it is used. 2 = made on Wednesday to use on Friday.">
              <input type="text" inputMode="numeric" value={setup.lead} onChange={(e) => setSetup((x) => ({ ...x, lead: e.target.value }))} aria-label="Days made ahead" style={{ ...ui.input, width: 120, textAlign: 'right' }} />
            </Field>
            <Field label="Prep days" hint="Pick the days it is made. None picked = any day.">
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {WEEK_DAYS.map((d) => {
                  const on = setup.days.includes(d.dow);
                  return (
                    <button key={d.dow} type="button" aria-pressed={on} style={dayBtn(on)}
                      onClick={() => setSetup((x) => ({ ...x, days: on ? x.days.filter((v) => v !== d.dow) : [...x.days, d.dow] }))}>{d.label}</button>
                  );
                })}
              </div>
            </Field>
            <div style={ui.sub}>
              {setup.row.keepsDays != null
                ? `Keeps for ${setup.row.keepsDays} ${setup.row.keepsDays === 1 ? 'day' : 'days'}, from the recipe's shelf life. The plan never makes more than that.`
                : 'No shelf life is set on the recipe, so the plan makes enough to reach the next prep day. Set Shelf life (days) on the recipe to cap it.'}
            </div>
          </Modal>
        )}
      </Sheet>
    );
  }

  return (
    <Sheet title={prepTitle(siteName)} sub={PREP_SUB} onClose={onClose} width={860}>
      {dayWords && <div style={{ ...ui.sub, marginBottom: 10 }}>Business day {dayWords}.</div>}
      {state.fallback && (
        <div style={{ marginBottom: 12 }}>
          <Notice tone="warn">{NEEDS_UPDATE} Until then this list is today's figures and Done ticks are off.</Notice>
        </div>
      )}
      <ErrorLine error={state.error} />
      {state.loading && <EmptyLine>Loading…</EmptyLine>}
      {!state.loading && state.rows.length === 0 && !state.error && (
        <EmptyLine>Nothing to make today. Items made here show once they are expected to be used or scheduled.</EmptyLine>
      )}
      {!state.loading && state.rows.length > 0 && (
        <TableWrap minWidth={760}>
          <thead>
            <tr>
              {PREP_COLUMNS.map((c, i) => <Th key={c} right={i > 0 && i < 5}>{c}</Th>)}
            </tr>
          </thead>
          <tbody>
            {state.rows.map((row) => {
              const key = row.recipe_id || row.output_item_id;
              const st = rowState(row);
              const canTick = !state.fallback && !!row.recipe_id;
              return (
                <tr key={key}>
                  <Td strong>
                    {row.name}
                    {row.horizon && row.horizon !== 'end of today' && <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 3 }}>up to {row.horizon}</div>}
                  </Td>
                  <Td num>{r1(row.on_hand)} {row.unit}</Td>
                  <Td num grey={!(row.scheduled > 0)}>{row.scheduled > 0 ? `${r1(row.scheduled)} ${row.unit}` : ''}</Td>
                  <Td num>{r1(row.expected)} {row.unit}</Td>
                  <Td num>
                    {st === 'covered'
                      ? <span style={{ color: 'var(--acc)', fontWeight: 700 }}>{makeWords(row)}</span>
                      : <b style={{ color: st === 'done' ? 'var(--acc)' : 'var(--amber, #F5A623)' }}>{makeWords(row)}</b>}
                  </Td>
                  <Td>
                    {st === 'done' && <Pill tone="good">Done</Pill>}
                    {st === 'open' && canTick && (
                      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                        <input type="text" inputMode="decimal" aria-label={`Made of ${row.name}`} style={qtyBox}
                          value={qty[row.recipe_id] ?? defaultTickQty(row)}
                          onChange={(e) => setQty((q) => ({ ...q, [row.recipe_id]: e.target.value }))}
                          disabled={busy === row.recipe_id} />
                        <span style={{ fontSize:15, color: 'var(--t3)' }}>{row.unit}</span>
                        <Btn small kind="primary" disabled={busy === row.recipe_id} onClick={() => tick(row)}>{busy === row.recipe_id ? 'Saving…' : 'Done'}</Btn>
                      </span>
                    )}
                    {st === 'open' && !canTick && <span style={{ fontSize:15, color: 'var(--t4)' }}>{state.fallback ? 'Ticks need the database update' : 'No company recipe yet'}</span>}
                    {row.ticks.map((t) => (
                      <div key={t.id || `${t.at}-${t.qty}`} style={tickLine}>
                        <span>{tickWords(t, row.unit, tz)}</span>
                        {t.id && !state.fallback && (
                          <button type="button" style={undoBtn} aria-label={`Undo ${tickWords(t, row.unit, tz)}`} title="Undo this tick"
                            disabled={busy === t.id} onClick={() => untick(t)}>x</button>
                        )}
                      </div>
                    ))}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </TableWrap>
      )}
      <div style={{ ...ui.sub, marginTop: 12 }}>A Done tick records who made it and when. It never changes what is on hand: making the batch on this screen does that.</div>
    </Sheet>
  );
}
