/**
 * Produce > Prep (5.12.308, the Prep page; spec of 15 Dec 2026, Peter's picks of 16 Dec 2026).
 *
 * One page that says what to make each day at one site and records each batch as it is made:
 *   day bar      today and the next 6 days
 *   each line    the fixed schedule first, then a top up in whole batches when the need is more than
 *                on hand plus the schedule. The need is the sales forecast; on a day the forecast needs
 *                none (or the item does not use it) the prep par for that weekday. From says which.
 *   Earlier days a day already passed, to read: what was made and by whom (PrepPast, 20270201a)
 *   change       any line's amount for a day (stock_prep_plan_set, kept with who and when)
 *   + Add a line an item made here that has nothing planned that day
 *   Steps        the recipe one step at a time, with the amounts for what that line makes (FollowRecipe)
 *   Settings     per item: fixed schedule (prep_schedule rows: days and batches), prep par by day,
 *                Use the forecast, days made ahead, prep days (stock_prep_settings_save, 20270130a)
 *   Record made  today's ticked lines, each through the batch paths that already move stock
 *                (lib/stock/prepRecord.js): the waiting planned batches are completed, else a new one
 *                is made, each once in the database (stock_batch_make). The done batches are the only
 *                record of what was made: today's Make is what is left, read back from the plan, and
 *                this page keeps nothing of its own.
 * Produce > Batches stays the record of what was made, with Print labels. The old Operations > Prep
 * schedule route opens this page. A database before 20270130a: the page is a list to read, says the
 * update is needed, and records and changes nothing.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { stockApi } from '../../../lib/stock/stockApi';
import { fetchPrepSchedule, savePrepItem, deletePrepItem } from '../../../lib/prep';
import { stockDayNow, ensureTodaysPlannedBatches, completePlannedBatch, produceBatch, plannedForItem } from '../../../lib/stock/production';
import { recordPrepLine } from '../../../lib/stock/prepRecord';
import OpsPrepSchedule from '../operations/OpsPrepSchedule';
import PrepPast from './PrepPast';
import BatchLabels from './BatchLabels';
import { supabase } from '../../../lib/supabase';
import StepsButton from '../../../components/StepsButton';
import { followingOf } from '../../../lib/stock/prepPlan';
import { Icon } from '../../../components/ServOSIcons';
import {
  WEEK_DAYS, addDays, addableItems, boxToQty, checkedQty, boxUnit, boxValue, canChange, changedWords, dayHead, dayName, dayRows, fromParts, hasBatch, keepChecks,
  factWords, leadDaysToSave, madeToday, makeParts, parBoxes, parToSave, planFromServer, prepDaysToSave, unitsWords, unreadableWords, warnWords, wholeDay,
} from '../../../lib/stock/prepPlan';
import { useStockScope } from '../../StockScope';
import { Btn, Switch, Modal, Field, Notice, TableWrap, Th, Td, ErrorLine, EmptyLine, PageHead, uiSv as ui } from '../stock/stockUi';

const SUB = 'What to make each day, and why. Check off what was made and record it in one go.';
const small = { fontSize: 15, color: 'var(--t3)', marginTop: 3, whiteSpace: 'normal' };
const warn = { fontSize: 15, color: 'var(--red)', fontWeight: 600, marginTop: 4, whiteSpace: 'normal' };
const dayBtn = (on) => ({ minHeight: 48, padding: '0 16px', borderRadius: 12, cursor: 'pointer', fontFamily: 'inherit', fontSize: 17, fontWeight: 600, border: on ? '1px solid var(--acc)' : '1px solid var(--bdr2)', background: on ? 'var(--acc-d)' : 'transparent', color: on ? 'var(--acc)' : 'var(--t2)' });
const chip = (on) => ({ minHeight: 44, minWidth: 56, padding: '0 10px', borderRadius: 10, cursor: 'pointer', fontFamily: 'inherit', fontSize: 16, fontWeight: 600, border: on ? '1px solid var(--acc)' : '1px solid var(--bdr2)', background: on ? 'var(--acc-d)' : 'transparent', color: on ? 'var(--acc)' : 'var(--t2)' });
const makeBtn = { display: 'block', width: '100%', minWidth: 132, whiteSpace: 'nowrap', minHeight: 48, padding: '6px 10px', background: 'transparent', border: '1px solid var(--bdr)', borderRadius: 10, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--t1)', textAlign: 'right', fontSize: 17 };
const linkBtn = { background: 'none', border: 0, padding: '6px 0', minHeight: 32, cursor: 'pointer', fontFamily: 'inherit', fontSize: 15, fontWeight: 600, color: 'var(--acc)', textAlign: 'left' };
const box = { ...ui.input, width: 90, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };

/**
 * A kitchen reads this on a tablet too: where the list is narrow the reason goes under the item's name, so the
 * amount and the Made button are always on screen and nothing scrolls sideways.
 */
const PREP_CSS = `
.prep-list{container-type:inline-size}
.prep-list .prep-why-in{display:none}
.prep-list .prep-made{display:flex;gap:10px;align-items:center;flex-wrap:nowrap}
@container (max-width:1080px){.prep-list .prep-made{flex-wrap:wrap}}
@container (max-width:860px){
  .prep-list th:nth-child(4),.prep-list td:nth-child(4){display:none}
  .prep-list .prep-why-in{display:block;margin:8px 0 4px;font-weight:400}
}
@container (max-width:640px){.prep-list th:nth-child(2),.prep-list td:nth-child(2){display:none}}
@container (max-width:520px){
  .prep-list thead{display:none}
  .prep-list table,.prep-list tbody{display:block}
  .prep-list tr{display:flex;flex-wrap:wrap;gap:10px;align-items:center;padding:14px;border-bottom:1px solid var(--bdr)}
  .prep-list tr:last-child{border-bottom:0}
  .prep-list td{display:block;padding:0!important;border:0!important}
  .prep-list td:nth-child(1){flex:1 1 100%}
  .prep-list td:nth-child(1)>div{max-width:none!important}
}
`;

/** The Made check of a line: the whole 48px button is the target, and the box is big enough to see across a kitchen. */
function MadeCheck({ on, disabled, name, onChange }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} aria-label={`${name} made`} disabled={disabled} onClick={() => onChange(!on)}
      style={{ display: 'inline-flex', gap: 10, alignItems: 'center', minHeight: 48, padding: '0 16px 0 12px', borderRadius: 12, cursor: 'pointer', fontFamily: 'inherit', fontSize: 17, fontWeight: 600, color: 'var(--t1)', background: on ? 'var(--grn-d, rgba(34,197,94,.12))' : 'var(--bg1)', border: `1px solid ${on ? 'var(--grn)' : 'var(--bdr2)'}` }}>
      <span aria-hidden="true" style={{ width: 26, height: 26, borderRadius: 8, display: 'grid', placeItems: 'center', flexShrink: 0, background: on ? 'var(--grn)' : 'transparent', border: `2px solid ${on ? 'var(--grn)' : 'var(--t3)'}`, color: '#fff' }}>
        {on && <Icon name="check" size={18} />}
      </span>
      Made
    </button>
  );
}

/** Why this much: each part on its own line, the amount first, then the reason in plain words under it. */
function Reasons({ row, k, days }) {
  return (
    <div style={{ display: 'grid', gap: 8, maxWidth: 340, whiteSpace: 'normal' }}>
      {fromParts(row, k, days).map((p, i) => (
        <div key={i}>
          <div>{p.amount && <b>{p.amount} </b>}<span style={{ color: p.amount ? 'var(--t2)' : 'var(--t1)' }}>{p.what}</span></div>
          {p.why && <div style={{ fontSize: 15, color: 'var(--t3)', marginTop: 2, lineHeight: 1.4 }}>{p.why}</div>}
        </div>
      ))}
    </div>
  );
}

/** The batch of this line made last today, for its label. */
const lastBatchOf = (row) => [...(row?.made?.batches || [])].filter((b) => b.id).sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))[0]?.id || null;

const dayLabel = (d) => (d.rel === 0 ? 'Today' : d.rel === 1 ? 'Tomorrow' : dayHead(d));

export default function PrepPage({ siteId }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  const toast = useCallback((words, type = 'success') => { try { showToast?.(words, type); } catch { /* a toast never breaks a save */ } }, [showToast]);
  const siteName = sc.siteName?.(siteId) || '';
  const canEdit = sc.canEditSite ? sc.canEditSite(siteId, 'site_facts') : true;   // the same rule stock_prep_settings_save checks

  const [state, setState] = useState({ loading: true, plan: null, error: null });
  const [k, setK] = useState(0);
  const [made, setMade] = useState({});      // recipeId -> { on, typed, seen } (seen: what was made when it was checked)
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);                // a second tap while recording does nothing (set before any await)
  const [edit, setEdit] = useState(null);    // { row, typed }
  const [adding, setAdding] = useState(null); // { recipeId, typed }
  const [setup, setSetup] = useState(null);  // the Settings sheet
  const [view, setView] = useState('list');  // list | schedule (the old Operations > Prep schedule, with due times and tasks)
  const [labelFor, setLabelFor] = useState(null);   // 5.12.318: the batch just made whose label is being printed
  const [past, setPast] = useState(null);    // 5.12.316: a day already passed ('YYYY-MM-DD'), to read

  const load = useCallback(async () => {
    if (!siteId) return { loading: false, plan: null, error: null };
    const p = await stockApi.prepPlan(siteId, 7);
    if (p.error) return { loading: false, plan: null, error: p.error };
    return { loading: false, plan: planFromServer(p.data), error: null };
  }, [siteId]);
  useEffect(() => { let live = true; load().then((s) => { if (live) setState(s); }); return () => { live = false; }; }, [load]);
  const reload = async () => {
    const next = await load();
    setState(next);
    // a check on a line somebody else has recorded since goes, and says so: the same batch is never made twice
    if (next.plan) {
      const { keep, dropped } = keepChecks(made, next.plan.rows);
      setMade(keep);
      if (dropped.length) toast(`${dropped.join(', ')}: somebody recorded this since you checked it. Look at what is left.`, 'error');
    }
  };

  const plan = state.plan;
  const days = plan?.days || [];
  const day = days.find((d) => d.k === k) || days[0] || null;
  const rows = useMemo(() => dayRows(plan?.rows, k), [plan, k]);
  const isToday = !!day && day.rel === 0;
  // without the database update (20270130a) the page is a list to read: nothing is recorded or changed here
  const live = !!plan?.pageReady;
  // only what is on screen to be checked: a line with nothing left is never recorded again
  const ticked = live && isToday ? rows.filter((r) => made[r.recipeId]?.on && madeToday(r).left > 0.0001) : [];

  // ── Record made: each ticked line through the batch paths that already move stock ──
  const recordMade = async () => {
    if (!ticked.length || lock.current) return;
    lock.current = true;
    setBusy(true);
    const deps = { stockDayNow, ensureTodaysPlannedBatches, plannedForItem, completePlannedBatch, produceBatch };
    const done = []; const failed = [];
    try {
      for (const row of ticked) {
        const qty = checkedQty(made[row.recipeId], row);
        const r = await recordPrepLine({ siteId, row, qty, today: plan.businessDay }, deps);
        if (r.ok) done.push(`${row.name} ${unitsWords(qty, row)}`); else failed.push(r.error);
      }
      if (done.length) toast(`Recorded: ${done.join(', ')}. Stock updated.`);
      if (failed.length) toast([...new Set(failed)].join(' '), 'error');
      setMade({});
      setState(await load());   // what is left and who made what come back from the done batches, never from here
    } finally {
      lock.current = false;
      setBusy(false);
    }
  };

  // ── one day's amount, and + Add a line ──
  const saveDay = async (row, qty) => {
    const r = await stockApi.prepPlanSet(siteId, row.recipeId, day.day, qty);
    if (r.error) { toast(r.error.message || String(r.error), 'error'); return false; }
    toast(qty == null ? `${row.name}: back to the planned amount.` : `${row.name}: make ${unitsWords(qty, row)} ${dayName(k, days)}.`);
    await reload();
    return true;
  };
  const saveEdit = async () => {
    const qty = boxToQty(edit.typed, edit.row);
    if (qty == null) { toast('Type an amount of 0 or more.', 'error'); return; }
    if (await saveDay(edit.row, qty)) setEdit(null);
  };
  const addable = useMemo(() => (plan ? addableItems(plan, k) : []), [plan, k]);
  const saveAdd = async () => {
    const item = addable.find((x) => x.recipeId === adding.recipeId);
    if (!item) { toast('Pick an item.', 'error'); return; }
    const qty = boxToQty(adding.typed, item);
    if (!(qty > 0)) { toast('Type how much to make.', 'error'); return; }
    if (await saveDay(item, qty)) setAdding(null);
  };

  if (!siteId) return <div style={ui.page}><PageHead title="Prep" sub={SUB} /><EmptyLine>Pick a site at the top.</EmptyLine></div>;

  return (
    <div style={ui.page}>
      <PageHead title={siteName && sc.multi ? `Prep at ${siteName}` : 'Prep'} sub={SUB}>
        {view === 'list' && live && !past && <Btn kind="soft" onClick={() => setAdding({ recipeId: addable[0]?.recipeId || '', typed: '' })} disabled={!addable.length || !day || !canChange(day)}>+ Add a line</Btn>}
        <Btn kind="soft" onClick={() => { if (view === 'schedule') reload(); setView(view === 'list' ? 'schedule' : 'list'); }}>{view === 'list' ? 'Schedule and times' : 'Back to the prep list'}</Btn>
        <Btn kind="soft" onClick={() => sc.go?.('batches')}>Batches</Btn>
      </PageHead>

      {view === 'schedule' && <OpsPrepSchedule key={siteId} siteId={siteId} embedded canEdit={canEdit} />}

      {view === 'list' && state.loading && <EmptyLine>Loading…</EmptyLine>}
      {view === 'list' && <ErrorLine error={state.error} />}

      {view === 'list' && plan && past && (
        <PrepPast siteId={siteId} today={plan.businessDay} day={past} onDay={setPast} onToday={() => { setPast(null); setK(0); reload(); }} />
      )}

      {view === 'list' && plan && !past && (
        <>
          {!live && (
            <div style={{ marginBottom: 16 }}><Notice tone="warn">This page needs a database update before it can record or change anything. Until then it is a list to read: record batches on Produce &gt; Batches. Ask ServOS to run the update.</Notice></div>
          )}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', margin: '4px 0 16px' }}>
            {live && plan.businessDay && <button type="button" style={dayBtn(false)} onClick={() => setPast(addDays(plan.businessDay, -1))}>‹ Earlier days</button>}
            <div role="tablist" aria-label="Day" style={{ display: 'contents' }}>
            {days.map((d) => (
              <button key={d.k} type="button" role="tab" aria-selected={d.k === k} style={dayBtn(d.k === k)} onClick={() => { setK(d.k); setMade({}); }}>{dayLabel(d)}</button>
            ))}
            </div>
          </div>

          {rows.length === 0 && (
            <EmptyLine>Nothing to make {day ? dayName(k, days) : ''}. A line shows when the schedule, the forecast or a prep par needs an item made here. Use + Add a line for anything extra.</EmptyLine>
          )}

          {rows.length > 0 && (
            <div className="prep-list">
            <style>{PREP_CSS}</style>
            <TableWrap>
              <thead><tr><Th>Item</Th><Th right>On hand now</Th><Th right>Make</Th><Th>From</Th><Th>{isToday ? 'Made' : ''}</Th></tr></thead>
              <tbody>
                {rows.map((row) => {
                  const today = k === 0 ? madeToday(row) : null;
                  const parts = makeParts(today ? today.left : row.make[k], row);
                  const w = warnWords(row, days);
                  const m = made[row.recipeId] || {};
                  const allMade = !!today && today.made > 0 && today.left <= 0.0001;
                  return (
                    <tr key={row.recipeId}>
                      <Td strong>
                        <div style={{ maxWidth: 260, whiteSpace: 'normal' }}>{row.name}</div>
                        {factWords(row) && <div style={{ ...small, maxWidth: 280, fontWeight: 400, lineHeight: 1.4 }}>{factWords(row)}</div>}
                        <div className="prep-why-in"><Reasons row={row} k={k} days={days} /></div>
                        <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', marginTop: 8, fontWeight: 400 }}>
                          <StepsButton client={supabase} locationId={siteId} {...followingOf(row, k, made[row.recipeId])} />
                          {live && canEdit && <button type="button" style={linkBtn} onClick={() => setSetup({ row })}>Settings</button>}
                        </div>
                        {w && <div style={{ ...warn, maxWidth: 260 }}>{w}</div>}
                        {k === 0 && unreadableWords(row) && <div style={{ ...warn, maxWidth: 260 }}>{unreadableWords(row)}</div>}
                      </Td>
                      <Td num>{unitsWords(row.onHand, row)}</Td>
                      <Td num>
                        <button type="button" style={{ ...makeBtn, borderColor: row.changed[k] ? 'var(--violet, #8B5CF6)' : 'var(--bdr)' }} disabled={!live || !canChange(day)}
                          onClick={() => setEdit({ row, typed: boxValue(wholeDay(row, k), row) })} aria-label={`${row.name}: make ${parts.main || 'none'} ${dayName(k, days)}. Change`}>
                          {parts.main ? <b>{parts.main}</b> : <span style={{ color: 'var(--t3)' }}>{allMade ? 'All made' : 'none'}</span>}
                          {parts.sub && <div style={{ fontSize: 15, color: 'var(--t3)' }}>{parts.sub}</div>}
                        </button>
                      </Td>
                      <Td><Reasons row={row} k={k} days={days} /></Td>
                      <Td>
                        {isToday && allMade && <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--grn)' }}>{today.words}</div>}
                        {isToday && live && !allMade && today.left > 0.0001 && (
                          <div className="prep-made">
                            <MadeCheck on={!!m.on} disabled={busy} name={row.name}
                              onChange={(on) => setMade((st) => ({ ...st, [row.recipeId]: { on, seen: row.made.qty } }))} />
                            {m.on && (
                              <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                                <input type="text" inputMode="decimal" aria-label={`How much ${row.name} was made`} style={box} value={m.typed ?? boxValue(today.left, row)} disabled={busy}
                                  onChange={(e) => setMade((s) => ({ ...s, [row.recipeId]: { ...s[row.recipeId], on: true, typed: e.target.value } }))} />
                                <span style={{ fontSize: 15, color: 'var(--t3)' }}>{boxUnit(row)}</span>
                              </span>
                            )}
                          </div>
                        )}
                        {isToday && !allMade && today.made > 0 && <div style={small}>{today.words} so far.</div>}
                        {isToday && lastBatchOf(row) && <button type="button" style={{ ...linkBtn, marginTop: 4 }} onClick={() => setLabelFor(lastBatchOf(row))}>Print label</button>}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </TableWrap>
            </div>
          )}

          {/* stays in reach at the foot of the screen while anything is checked, however long the list */}
          {isToday && live && ticked.length > 0 && (
            <div style={{ position: 'sticky', bottom: 16, zIndex: 3, display: 'flex', gap: 14, alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', marginTop: 16, padding: '12px 12px 12px 20px', borderRadius: 16, background: 'var(--bg1)', border: '1px solid var(--bdr2)', boxShadow: '0 8px 28px rgba(0,0,0,.14)' }}>
              <span style={{ fontSize: 17 }}><b>{ticked.length} checked.</b> <span style={{ color: 'var(--t2)' }}>Recording moves stock.</span></span>
              <Btn kind="primary" disabled={busy} onClick={recordMade}>{busy ? 'Recording…' : `Record made (${ticked.length})`}</Btn>
            </div>
          )}
        </>
      )}

      {labelFor && <BatchLabels siteId={siteId} startBatchId={labelFor} onClose={() => setLabelFor(null)} />}

      {edit && (
        <Modal title={edit.row.name} sub={`Make ${dayName(k, days)}`} onClose={() => setEdit(null)} width={520}
          footer={<>
            {changedWords(edit.row, k) && <Btn onClick={async () => { if (await saveDay(edit.row, null)) setEdit(null); }}>Back to the planned amount</Btn>}
            <Btn onClick={() => setEdit(null)}>Cancel</Btn>
            <Btn kind="primary" onClick={saveEdit}>Save</Btn>
          </>}>
          <Field label={`Make ${k === 0 ? 'today in all' : ''} (${boxUnit(edit.row)})`} hint={[hasBatch(edit.row) ? `One batch is ${unitsWords(edit.row.batch, edit.row)}.` : '', k === 0 && edit.row.made.qty > 0 ? `${madeToday(edit.row).words} already: it counts towards this.` : ''].filter(Boolean).join(' ') || null}>
            <input type="text" inputMode="decimal" autoFocus style={{ ...ui.input, maxWidth: 200 }} value={edit.typed} onChange={(e) => setEdit({ ...edit, typed: e.target.value })} />
          </Field>
          {changedWords(edit.row, k) && <div style={small}>{changedWords(edit.row, k)}</div>}
        </Modal>
      )}

      {adding && (
        <Modal title="Add a line" sub={`Something extra to make ${dayName(k, days)}`} onClose={() => setAdding(null)} width={560}
          footer={<><Btn onClick={() => setAdding(null)}>Cancel</Btn><Btn kind="primary" onClick={saveAdd}>Add</Btn></>}>
          <Field label="Item made here">
            <select style={ui.input} value={adding.recipeId} onChange={(e) => setAdding({ ...adding, recipeId: e.target.value })}>
              {addable.map((x) => <option key={x.recipeId} value={x.recipeId}>{x.name}</option>)}
            </select>
          </Field>
          {(() => {
            const item = addable.find((x) => x.recipeId === adding.recipeId);
            return (
              <Field label={`How much (${item ? boxUnit(item) : ''})`} hint={item && hasBatch(item) ? `One batch is ${unitsWords(item.batch, item)}.` : null}>
                <input type="text" inputMode="decimal" style={{ ...ui.input, maxWidth: 200 }} value={adding.typed} onChange={(e) => setAdding({ ...adding, typed: e.target.value })} />
              </Field>
            );
          })()}
        </Modal>
      )}

      {setup && <PrepSettings siteId={siteId} row={setup.row} onClose={() => setSetup(null)} onSaved={async () => { setSetup(null); await reload(); }} toast={toast} />}
    </div>
  );
}

/** Settings for one item at one site: fixed schedule, prep par, the forecast switch, days ahead, prep days. */
function PrepSettings({ siteId, row, onClose, onSaved, toast }) {
  const [lead, setLead] = useState(String(row.leadDays || 0));
  const [prepDays, setPrepDays] = useState(row.prepDays || []);
  const [useFc, setUseFc] = useState(row.useForecast !== false);
  const [par, setPar] = useState(parBoxes(row.par));
  const [sched, setSched] = useState(null);   // prep_schedule rows of this item
  const [gone, setGone] = useState([]);
  const [saving, setSaving] = useState(false);
  const schedUnit = hasBatch(row) ? 'batch' : (row.baseUnit || row.unit || '');

  useEffect(() => {
    let live = true;
    fetchPrepSchedule(siteId).then(({ data }) => {
      if (!live) return;
      setSched((data || []).filter((s) => s.outputItemId && s.outputItemId === row.outputItemId)
        .map((s) => ({ ...s, typed: s.qty == null ? '' : String(s.qty), days: s.daysOfWeek || [] })));
    });
    return () => { live = false; };
  }, [siteId, row.outputItemId]);

  const toggle = (list, d) => (list.includes(d) ? list.filter((x) => x !== d) : [...list, d]);

  const save = async () => {
    const l = leadDaysToSave(lead);
    if (l == null) { toast('Days made ahead must be a whole number from 0 to 14.', 'error'); return; }
    const p = parToSave(par);
    if (p == null) { toast('A prep par must be a number of 0 or more.', 'error'); return; }
    for (const s of sched || []) {
      if (!(Number(s.typed) > 0)) { toast('Each fixed schedule line needs an amount above 0.', 'error'); return; }
    }
    setSaving(true);
    const r = await stockApi.prepSettingsSave(siteId, row.recipeId, l, prepDaysToSave(prepDays), useFc, p);
    if (r.error) { setSaving(false); toast(r.error.message || String(r.error), 'error'); return; }
    for (const s of sched || []) {
      const { error } = await savePrepItem({
        id: s.id, name: s.name || row.name, qty: Number(s.typed), unit: s.unit || schedUnit, dueTime: s.dueTime || '',
        daysOfWeek: s.days, active: s.active !== false, sortOrder: s.sortOrder ?? 0, outputItemId: row.outputItemId, recipeId: s.recipeId || row.siteRecipeId,
      }, siteId);
      if (error) { setSaving(false); toast(`The fixed schedule was not saved: ${error.message || error}`, 'error'); return; }
    }
    for (const id of gone) await deletePrepItem(id, siteId);
    setSaving(false);
    toast(`${row.name}: settings saved.`);
    onSaved();
  };

  return (
    <Modal title={`${row.name}: settings`} sub="How this site preps it" onClose={onClose} width={760}
      footer={<><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" disabled={saving || sched == null} onClick={save}>{saving ? 'Saving…' : 'Save settings'}</Btn></>}>
      <Field label="Fixed schedule" hint={`Always made on these days, whatever the forecast says. In ${hasBatch(row) ? `batches of ${unitsWords(row.batch, row)}` : row.unit}.`}>
        {sched == null && <div style={small}>Loading…</div>}
        {(sched || []).map((s, i) => (
          <div key={s.id || `n${i}`} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 10 }}>
            {WEEK_DAYS.map((d) => <button key={d.dow} type="button" style={chip(s.days.includes(d.dow))} onClick={() => setSched(sched.map((x, j) => (j === i ? { ...x, days: toggle(x.days, d.dow) } : x)))}>{d.label}</button>)}
            <input type="text" inputMode="decimal" aria-label="Amount" style={box} value={s.typed} onChange={(e) => setSched(sched.map((x, j) => (j === i ? { ...x, typed: e.target.value } : x)))} />
            <span style={{ fontSize: 15, color: 'var(--t3)' }}>{(s.unit || schedUnit) === 'batch' ? 'batches' : (s.unit || schedUnit)}</span>
            <Btn small onClick={() => { if (s.id) setGone([...gone, s.id]); setSched(sched.filter((_, j) => j !== i)); }}>Remove</Btn>
          </div>
        ))}
        {sched != null && <Btn small kind="soft" onClick={() => setSched([...sched, { id: null, name: row.name, unit: schedUnit, typed: '1', days: [], active: true }])}>+ Add a schedule line</Btn>}
        {sched != null && sched.some((s) => !s.days.length) && <div style={small}>A line with no days picked is made every day.</div>}
      </Field>

      <Field label="Use the sales forecast" hint="On: the forecast says how much is needed each day, and the prep par is used only on a day it needs none. Off: the prep par and the fixed schedule only.">
        <Switch on={useFc} onChange={setUseFc} ariaLabel="Use the sales forecast" />
      </Field>
      <Field label={`Prep par by day (${row.unit})`} hint="How much is needed on that day. Leave a day empty for none.">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {WEEK_DAYS.map((d, i) => (
            <label key={d.dow} style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 15, color: 'var(--t3)' }}>
              {d.label}
              <input type="text" inputMode="decimal" style={{ ...box, width: 76 }} value={par[i]} onChange={(e) => setPar(par.map((v, j) => (j === i ? e.target.value : v)))} />
            </label>
          ))}
        </div>
      </Field>

      <Field label="Days made ahead" hint="0 for made the same day it is used.">
        <input type="text" inputMode="numeric" style={{ ...ui.input, maxWidth: 120 }} value={lead} onChange={(e) => setLead(e.target.value)} />
      </Field>
      <Field label="Prep days" hint="The days the kitchen makes it. None picked: any day.">
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {WEEK_DAYS.map((d) => <button key={d.dow} type="button" style={chip(prepDays.includes(d.dow))} onClick={() => setPrepDays(toggle(prepDays, d.dow))}>{d.label}</button>)}
        </div>
      </Field>
    </Modal>
  );
}
