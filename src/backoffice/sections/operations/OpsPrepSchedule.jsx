// OpsPrepSchedule — Back Office editor for scheduled batch cooks ("prep schedule"). Defines what to
// prep, how much, by when and on which days. The Manager Kitchen tab shows today's items and lets a
// cook tap "Record" against each. (Back Office → Operations → Prep schedule.)
import { useStockScope } from '../../StockScope';
import { useEffect, useState, useCallback } from 'react';
import { useStore } from '../../../store';
import { fetchPrepSchedule, savePrepItem, deletePrepItem } from '../../../lib/prep';
import { fetchInventoryItems } from '../../../lib/stock/data';
import { fetchRecipes } from '../../../lib/stock/recipes';
import { Icon } from '../../../components/ServOSIcons';
import { scheduleUnitOptions } from '../../../lib/stock/productionRules';
import { unitDimension } from '../../../lib/stock/units';

const field = { width: '100%', background: 'var(--bg2)', color: 'var(--t1)', border: '1px solid var(--bdr)', borderRadius: 8, padding: '8px 10px', fontSize:16, outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit' };
const lbl = { display: 'block', fontSize:15, fontWeight: 700, color: 'var(--t3)', marginBottom: 5 };
const th = { padding: '8px 10px', borderBottom: '1px solid var(--bdr)', fontWeight: 600, color: 'var(--t3)', textAlign: 'left', fontSize:15 };
const td = { padding: '9px 10px', borderBottom: '1px solid var(--bg2)', fontSize:16, color: 'var(--t1)' };
const DAYS = [[1, 'Mon'], [2, 'Tue'], [3, 'Wed'], [4, 'Thu'], [5, 'Fri'], [6, 'Sat'], [0, 'Sun']];
const UNITS = ['L', 'kg', 'g', 'ml', 'each', 'portions', 'trays', 'batch'];
const blank = () => ({ id: null, name: '', qty: '', unit: 'L', dueTime: '', daysOfWeek: [], active: true, outputItemId: '', recipeId: '' });
const daysLabel = (a) => (!a || a.length === 0 ? 'Every day' : DAYS.filter(([n]) => a.includes(n)).map(([, l]) => l).join(' '));

// 5.12.308: the schedule list now lives inside Produce > Prep (Schedule and times). It works on the site
// picked at the top (siteId), never the signed in venue, so a multi site company edits the right kitchen.
export default function OpsPrepSchedule({ siteId = null, embedded = false, canEdit = true } = {}) {
  const showToast = useStore((s) => s.showToast);
  const locId = siteId;
  // a company with many sites always sees whose schedule this is
  const sc = useStockScope();
  const siteName = sc.multi ? sc.siteName(siteId) || '' : '';
  const [items, setItems] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);
  const [madeItems, setMadeItems] = useState([]);
  const [recipesByOutput, setRecipesByOutput] = useState({});
  useEffect(() => {
    const loc = siteId;
    if (!loc) return;
    fetchInventoryItems(loc).then(({ data }) => setMadeItems((data || []).filter(i => i.kind === 'MADE' && !i.archivedAt)));
    fetchRecipes(loc).then(({ data }) => {
      const m = {}; (data || []).forEach(r => { if (r.outputItemId && !r.archivedAt) m[r.outputItemId] = r; });
      setRecipesByOutput(m);
    });
  }, [siteId]);   // item being edited, or blank() for new
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const loc = locId;
    if (!loc) { setItems([]); setLoading(false); return; }
    const { data } = await fetchPrepSchedule(loc);
    setItems(data || []); setLoading(false);
  }, [locId]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- the load on mount and on a site change
  useEffect(() => { reload(); }, [reload]);

  const save = async () => {
    if (!canEdit) return;
    if (!editing.name.trim()) { showToast('Give the prep item a name', 'error'); return; }
    setBusy(true);
    const { error } = await savePrepItem({ ...editing, sortOrder: editing.sortOrder ?? items.length }, locId);
    setBusy(false);
    if (error) { showToast(error.message || 'Could not save', 'error'); return; }
    setEditing(null); showToast('Prep item saved', 'success'); reload();
  };
  const remove = async (id) => {
    const { error } = await deletePrepItem(id, locId);
    if (error) { showToast(error.message || 'Could not remove', 'error'); return; }
    showToast('Removed', 'info'); reload();
  };
  const toggleDay = (d) => setEditing((e) => ({ ...e, daysOfWeek: e.daysOfWeek.includes(d) ? e.daysOfWeek.filter((x) => x !== d) : [...e.daysOfWeek, d] }));

  return (
    <div className="sv-form sv-report" style={embedded ? { padding: 0 } : { height: '100%', overflowY: 'auto', padding: '24px 32px 40px', boxSizing: 'border-box' }}>
      <div className="sv-hello" style={{ marginBottom: 18 }}>
        <div style={{ minWidth: 0 }}>
          <div className="sv-where">{embedded ? 'Produce > Prep' : 'Operations'}</div>
          <h1 className="sv-h1">{embedded ? 'Schedule and times' : 'Prep schedule'}{siteName ? ` at ${siteName}` : ''}</h1>
          <p className="sv-sub">Every fixed cook and prep task, with the days and the time it is due. Cooks linked to a made item move stock and show on the Prep list; the others are tasks the kitchen checks off in the Manager app.</p>
        </div>
        {canEdit && <button onClick={() => setEditing(blank())} style={{ ...field, width: 'auto', cursor: 'pointer', fontWeight: 700, color: 'var(--acc)', border: '1px solid var(--acc)', display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name="plus" size={15} /> Add prep item</button>}
      </div>

      {sc.failed && <div style={{ color: 'var(--red)', fontSize: 16, marginBottom: 12 }}>Your list of sites could not be read, so this is the schedule of the venue you are signed in to.</div>}
      {loading ? <div style={{ color: 'var(--t3)', padding: 16, fontSize:16 }}>Loading…</div> : items.length === 0 ? (
        <div style={{ border: '1px dashed var(--bdr)', borderRadius: 10, padding: 28, textAlign: 'center', color: 'var(--t3)', fontSize:16, marginTop: 10 }}>
          No prep items yet. Add things you batch-cook on a schedule (stocks, sauces, pickles…).
        </div>
      ) : (
        <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 10 }}>
          <thead><tr><th style={th}>Item</th><th style={th}>Qty</th><th style={th}>Due by</th><th style={th}>Days</th><th style={th}>Status</th><th style={{ ...th, textAlign: 'right' }}>—</th></tr></thead>
          <tbody>
            {items.map((it) => (
              <tr key={it.id}>
                <td style={{ ...td, fontWeight: 700 }}>{it.name}</td>
                <td style={td}>{it.qty != null ? `${it.qty} ${it.unit || ''}`.trim() : '—'}</td>
                <td style={td}>{it.dueTime || '—'}</td>
                <td style={{ ...td, color: 'var(--t3)' }}>{daysLabel(it.daysOfWeek)}</td>
                <td style={td}>{it.active ? <span style={{ color: 'var(--grn, #22c55e)', fontWeight: 700 }}>Active</span> : <span style={{ color: 'var(--t4)' }}>Off</span>}</td>
                <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                  {canEdit && <button onClick={() => setEditing({ ...it })} style={{ ...field, width: 'auto', cursor: 'pointer', padding: '5px 10px', marginRight: 6 }}>Edit</button>}
                  {canEdit && <button onClick={() => remove(it.id)} style={{ ...field, width: 'auto', cursor: 'pointer', padding: '5px 10px', color: 'var(--red, #ef4444)', border: '1px solid var(--red, #ef4444)' }}>Delete</button>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {editing && (
        <div onClick={() => !busy && setEditing(null)} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.5)', display: 'grid', placeItems: 'center', zIndex: 1000, padding: 16 }}>
          <div onClick={(e) => e.stopPropagation()} style={{ background: 'var(--bg)', border: '1px solid var(--bdr)', borderRadius: 14, padding: 22, width: 'min(460px,100%)', maxHeight: '90vh', overflowY: 'auto' }}>
            <h3 style={{ margin: '0 0 16px', fontSize: 17, color: 'var(--t1)' }}>{editing.id ? 'Edit prep item' : 'New prep item'}</h3>

            <label style={lbl}>Name</label>
            {/* v5.5.931 — link the cook to a MADE stock item. Picking one wires the batch
                recipe: recording the cook then consumes ingredients and stocks the output.
                "Not linked" keeps the old behaviour (a log-only reminder). */}
            <select value={editing.outputItemId || ''} onChange={(e) => {
              const it = madeItems.find(m => m.id === e.target.value);
              const rec = it ? recipesByOutput[it.id] : null;
              // v5.11.65: a linked cook starts in a unit the item is measured in: the recipe's yield
              // unit when it is in the item's dimension, else the item's base unit. Never the blank
              // row's 'L' on an item counted in each.
              const yieldOk = it && rec?.yieldUnit && unitDimension(rec.yieldUnit) === unitDimension(it.baseUnit);
              setEditing({ ...editing, outputItemId: it?.id || '', recipeId: rec?.id || '',
                name: it ? it.name : editing.name, unit: it ? (yieldOk ? rec.yieldUnit : (it.baseUnit || editing.unit)) : editing.unit });
            }} style={{ ...field, marginBottom: 8 }}>
              <option value="">Not linked to stock (reminder only)</option>
              {/* v5.5.938: EXACTLY the same label as the Batches dropdown — item name first,
                  recipe name in brackets when it differs. Two screens, one string. */}
              {madeItems.map(m => {
                const rec = recipesByOutput[m.id];
                const showRec = rec?.name && rec.name.trim().toLowerCase() !== (m.name || '').trim().toLowerCase();
                return <option key={m.id} value={m.id}>{m.name}{showRec ? ` (${rec.name})` : ''}{rec ? '' : ' (no recipe yet)'}</option>;
              })}
            </select>
            {editing.outputItemId && !editing.recipeId && <div style={{ fontSize:15, color: 'var(--amb,#e8a020)', marginBottom: 8, display: 'flex', alignItems: 'flex-start', gap: 6 }}><Icon name="warn" size={13} /><span>This item has no batch recipe — add one on the item's Recipe tab, or the cook will log without moving stock.</span></div>}
            <input value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="e.g. Chicken stock" style={field} autoFocus />

            <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
              <div style={{ flex: 1 }}>
                <label style={lbl}>Batch size</label>
                <input value={editing.qty} onChange={(e) => setEditing({ ...editing, qty: e.target.value.replace(/[^0-9.]/g, '') })} inputMode="decimal" placeholder="8" style={field} />
              </div>
              <div style={{ flex: 1 }}>
                <label style={lbl}>Unit</label>
                {(() => {
                  // v5.11.65: a cook linked to a stock item offers only that item's units (its base
                  // unit, its own named packs) plus batch, one recipe yield. 'portions' on a litre
                  // item used to complete as litres; now it cannot be chosen, and one already saved
                  // is shown as not understood. A reminder only cook keeps the free list.
                  const linked = madeItems.find(m => m.id === editing.outputItemId);
                  const opts = linked ? scheduleUnitOptions({ baseUnit: linked.baseUnit, packaging: linked.packaging || [] }, editing.unit) : UNITS.map(u => ({ value: u, label: u }));
                  const stale = opts.find(o => o.stale);
                  return (
                    <>
                      <select value={editing.unit} onChange={(e) => setEditing({ ...editing, unit: e.target.value })} style={{ ...field, borderColor: stale && stale.value === editing.unit ? 'var(--red, #ef4444)' : undefined }}>
                        {opts.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                      {stale && stale.value === editing.unit && <div style={{ fontSize:15, color: 'var(--red, #ef4444)', marginTop: 4 }}>Pick a unit the item is measured in, or batch, or the cook cannot be completed.</div>}
                    </>
                  );
                })()}
              </div>
              <div style={{ flex: 1 }}>
                <label style={lbl}>Due by</label>
                {/* v5.5.934: was <input type=time> — Safari reports a partially-entered
                    time as EMPTY, so "due by" silently saved as blank. Two dropdowns
                    cannot half-exist. */}
                <div style={{ display: 'flex', gap: 6 }}>
                  <select value={(editing.dueTime || '').slice(0, 2)} onChange={(e) => {
                    const h = e.target.value;
                    setEditing({ ...editing, dueTime: h === '' ? '' : `${h}:${(editing.dueTime || '').slice(3, 5) || '00'}` });
                  }} style={field}>
                    <option value="">No due time</option>
                    {Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0')).map(h => <option key={h} value={h}>{h}</option>)}
                  </select>
                  <select value={(editing.dueTime || '').slice(3, 5)} disabled={!editing.dueTime}
                    onChange={(e) => setEditing({ ...editing, dueTime: `${(editing.dueTime || '').slice(0, 2)}:${e.target.value}` })} style={field}>
                    {['00', '15', '30', '45'].map(mnt => <option key={mnt} value={mnt}>{mnt}</option>)}
                  </select>
                </div>
              </div>
            </div>

            <label style={{ ...lbl, marginTop: 14 }}>Days</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {DAYS.map(([n, l]) => {
                const on = editing.daysOfWeek.includes(n);
                return <button key={n} onClick={() => toggleDay(n)} style={{ ...field, width: 'auto', cursor: 'pointer', padding: '7px 12px', fontWeight: 700, color: on ? '#06130C' : 'var(--t2)', background: on ? 'var(--acc)' : 'var(--bg2)', border: `1px solid ${on ? 'var(--acc)' : 'var(--bdr)'}` }}>{l}</button>;
              })}
            </div>
            <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 6 }}>No days selected = every day.</div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 9, marginTop: 16, cursor: 'pointer', fontSize:16, color: 'var(--t1)' }}>
              <input type="checkbox" checked={editing.active} onChange={(e) => setEditing({ ...editing, active: e.target.checked })} /> Active (show in the Manager app)
            </label>

            <div style={{ display: 'flex', gap: 10, marginTop: 22 }}>
              <button onClick={() => setEditing(null)} disabled={busy} style={{ ...field, cursor: 'pointer', fontWeight: 700, color: 'var(--t2)' }}>Cancel</button>
              <button onClick={save} disabled={busy} style={{ ...field, cursor: 'pointer', fontWeight: 800, color: '#06130C', background: 'var(--acc)', border: '1px solid var(--acc)' }}>{busy ? 'Saving…' : 'Save'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
