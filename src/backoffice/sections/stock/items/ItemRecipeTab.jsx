// src/backoffice/sections/stock/items/ItemRecipeTab.jsx
//
// 5.12.318: what goes into a made item, on the item itself (v5.5.925: "asking people to know a separate
// Recipes screen was the model leaking through"). The older one site screen had this tab; the item page
// has it now, for an item that is made here.
//   One site company   the recipe is edited right here: what a batch makes, its ingredients with the units
//                      each one understands, Save (one call, stock_save_recipe as Inventory, which also
//                      works the item's cost out again). What the recipe carries and this tab does not
//                      show (wastage, usable %, order types, method, photo) is sent back as it was.
//   Many sites         the recipe is one company record with its own page: its name opens it there.
// Open the whole recipe goes to Produce > Recipes, for its steps, shelf life and allergens.

import { useCallback, useEffect, useState } from 'react';
import { useStore } from '../../../../store';
import { useStockScope } from '../../../StockScope';
import { fetchInventoryItems } from '../../../../lib/stock/data';
import { fetchRecipes, saveRecipeWithLines } from '../../../../lib/stock/recipes';
import { recipesMaking } from '../../../../lib/stock/siteItemReads';
import { US_UNITS, ALL_UNITS, unitDimension } from '../../../../lib/stock/units';
import { unitPickList } from '../../../../lib/stock/stockRegion';
import { unitOptions } from '../../../../lib/stock/uom';
import { reportSave } from '../../../../lib/saveHealth';
import { siteRow } from '../../../../lib/stock/oneSiteItem';
import { Btn, Field, ErrorLine, EmptyLine, uiSv as ui } from '../stockUi';

const INV = Object.freeze({ section: 'inventory' });
const UK_UNITS = unitPickList('GBP').list;
const US_LIST = unitPickList('USD', Object.keys(ALL_UNITS)).list;
const sameDimUnits = (baseUnit) => { const dim = unitDimension(baseUnit); return (US_UNITS[baseUnit] ? US_LIST : UK_UNITS).filter((u) => u.dimension === dim).map((u) => u.code); };
const packsOfItem = (it) => (it?.packaging || []).map((f) => ({ id: f.id, name: f.name, qtyInBase: f.qtyInBase }));

export default function ItemRecipeTab({ detail, siteId = null, reload, onDirty = null }) {
  const sc = useStockScope();
  return sc.multi ? <CompanyRecipes detail={detail} /> : <RecipeHere key={siteRow(detail, siteId)?.site_item_id || 'none'} detail={detail} siteId={siteId} reload={reload} onDirty={onDirty} />;
}

/** Many sites: the company recipes that make the item, each a link to its own page. */
function CompanyRecipes({ detail }) {
  const sc = useStockScope();
  const itemId = detail?.item?.id || null;
  const [state, setState] = useState({ rows: null, error: null });
  useEffect(() => {
    let live = true;
    recipesMaking(itemId).then((r) => { if (live) setState({ rows: r.data || [], error: r.error }); });
    return () => { live = false; };
  }, [itemId]);
  if (state.error) return <ErrorLine error={state.error} />;
  if (!state.rows) return <div style={ui.sub}>Loading…</div>;
  if (!state.rows.length) return <div style={ui.card}><EmptyLine>No recipe makes this item yet. Add one on Recipes, with this item as what it makes.</EmptyLine></div>;
  return (
    <div style={{ ...ui.card, display: 'grid', gap: 10, justifyItems: 'start' }}>
      <div style={ui.sub}>{state.rows.length === 1 ? 'This recipe makes it.' : 'These recipes make it.'}</div>
      {state.rows.map((r) => (sc.canOpen?.('recipes')
        ? <Btn key={r.id} kind="soft" onClick={() => sc.go('recipes', { open: { recipeId: r.id, tab: 'ingredients' } })}>{r.name}</Btn>
        : <div key={r.id} style={{ fontSize: 17, fontWeight: 700 }}>{r.name}</div>))}
    </div>
  );
}

/** One site: the recipe itself, edited here. */
function RecipeHere({ detail, siteId, reload, onDirty }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  const item = detail?.item || {};
  const madeId = siteRow(detail, siteId)?.site_item_id || null;
  const baseUnit = item.base_unit || 'each';
  const editor = !!sc.canEditCompany('inventory') && !item.archived_at;
  const [recipe, setRecipe] = useState(null);     // null = loading, {} = none yet
  const [items, setItems] = useState([]);
  const [lines, setLines] = useState([]);
  const [yieldQty, setYieldQty] = useState('1');
  const [yieldUnit, setYieldUnit] = useState(baseUnit);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const say = (words, tone = 'success') => { try { showToast?.(words, tone); } catch { /* no toast, no harm */ } };

  const read = useCallback(() => Promise.all([fetchRecipes(siteId), fetchInventoryItems(siteId)]), [siteId]);
  useEffect(() => {
    let live = true;
    read().then(([rec, its]) => {
      if (!live) return;
      if (rec.error || its.error) { setError(rec.error || its.error); return; }
      const r = madeId ? (rec.data || []).find((x) => x.outputItemId === madeId && !x.archivedAt) : null;
      setItems(its.data || []);
      setRecipe(r || {});
      if (r) {
        setYieldQty(String(r.yieldQty ?? 1)); setYieldUnit(r.yieldUnit || baseUnit);
        setLines((r.lines || []).map((l) => ({ componentItemId: l.componentItemId, qty: String(l.qty), unit: l.unit, usablePct: l.usablePct, note: l.note, orderTypes: l.orderTypes })));
      }
    });
    return () => { live = false; };
  }, [read, madeId, baseUnit]);

  // what is typed and not saved: the page asks before it is left
  const typed = JSON.stringify([yieldQty, yieldUnit, lines]);
  const [saved, setSaved] = useState(null);
  if (recipe !== null && saved === null) setSaved(typed);
  const dirty = saved !== null && saved !== typed;
  useEffect(() => { onDirty?.(dirty); return () => onDirty?.(false); }, [dirty, onDirty]);

  const components = items.filter((i) => !i.archivedAt && i.id !== madeId);
  const addLine = () => setLines((ls) => [...ls, { componentItemId: '', qty: '', unit: '' }]);
  const updLine = (i, k, v) => setLines((ls) => ls.map((l, j) => {
    if (j !== i) return l;
    const next = { ...l, [k]: v };
    // picking another ingredient starts from that item's own base unit
    if (k === 'componentItemId' && v !== l.componentItemId) next.unit = components.find((x) => x.id === v)?.baseUnit || l.unit;
    return next;
  }));
  const rmLine = (i) => setLines((ls) => ls.filter((_, j) => j !== i));

  const save = async () => {
    const keep = lines.filter((l) => l.componentItemId && Number(l.qty) > 0);
    if (!keep.length) { say('Add at least one ingredient.', 'error'); return; }
    if (!(Number(yieldQty) > 0)) { say('Type how much a batch makes.', 'error'); return; }
    setSaving(true);
    const res = await saveRecipeWithLines({
      ...(recipe?.id ? { id: recipe.id, rowVersion: recipe.rowVersion ?? null } : {}),
      name: recipe?.name || `${item.name} (batch)`, recipeType: recipe?.recipeType || 'BATCH', outputItemId: madeId,
      yieldQty: Number(yieldQty), yieldUnit: yieldUnit || baseUnit,
      wastagePct: recipe?.wastagePct ?? 0, gpTargetPct: recipe?.gpTargetPct ?? null,
      method: recipe?.method || null, photo: recipe?.photo || null, status: recipe?.status || 'active',
      lines: keep.map((l, i) => ({
        componentItemId: l.componentItemId, qty: Number(l.qty), unit: l.unit || 'each', sortOrder: i,
        usablePct: l.usablePct == null ? 100 : Number(l.usablePct), note: l.note || null, orderTypes: l.orderTypes || null,
      })),
    }, siteId, INV);
    setSaving(false);
    const bad = res.stage === 'recipe' || res.stage === 'lines' ? res.error : null;
    reportSave('recipe', bad);
    if (bad || !res.data) { say(bad?.message || 'The recipe did not save. Try again.', 'error'); return; }
    // the next save from this tab carries the recipe it just wrote (a new recipe is not added twice)
    setRecipe((r) => ({ ...(r || {}), id: res.data.id, rowVersion: res.data.rowVersion ?? null }));
    setSaved(typed);
    if (res.costOk !== false) say('Recipe saved. Cost updated from its ingredients.');
    else say('Recipe saved, but the cost was NOT worked out again: check every ingredient has a price and a unit it understands.', 'warning');
    reload?.();
  };

  if (error) return <ErrorLine error={error} />;
  if (recipe === null) return <div style={ui.sub}>Loading…</div>;
  const yieldUnits = unitOptions({ baseUnit, formats: [] }, sameDimUnits(baseUnit));
  return (
    <div style={ui.card}>
      <div style={{ ...ui.sub, marginBottom: 14 }}>What goes into a batch of <b style={{ color: 'var(--t1)' }}>{item.name}</b>, and how much a batch makes. Saving works out its cost from the ingredients.</div>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
        <Field label="A batch makes"><input type="number" min="0" step="any" value={yieldQty} disabled={!editor} onChange={(e) => setYieldQty(e.target.value)} aria-label="A batch makes" style={{ ...ui.input, width: 130 }} /></Field>
        <Field label="Unit">
          <select value={yieldUnit} disabled={!editor} onChange={(e) => setYieldUnit(e.target.value)} aria-label="Unit a batch makes" style={{ ...ui.input, width: 170 }}>
            {yieldUnits.map((o) => <option key={o.token} value={o.token}>{o.label}</option>)}
            {yieldUnit && !yieldUnits.some((o) => o.token === yieldUnit) && <option value={yieldUnit}>{yieldUnit} (not a unit this item understands)</option>}
          </select>
        </Field>
      </div>

      <div style={ui.label}>Ingredients</div>
      <div style={{ display: 'grid', gap: 8, marginBottom: 14 }}>
        {lines.length === 0 && <div style={ui.sub}>No ingredients yet.</div>}
        {lines.map((l, i) => {
          const c = components.find((x) => x.id === l.componentItemId);
          const opts = c ? unitOptions({ baseUnit: c.baseUnit, formats: packsOfItem(c) }, sameDimUnits(c.baseUnit)) : [];
          const known = opts.some((o) => o.token === l.unit);
          return (
            <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <select value={l.componentItemId} disabled={!editor} onChange={(e) => updLine(i, 'componentItemId', e.target.value)} aria-label={`Ingredient ${i + 1}`} style={{ ...ui.input, flex: '1 1 220px', width: 'auto', minWidth: 0 }}>
                <option value="">Pick an ingredient</option>
                {components.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
              <input type="number" min="0" step="any" placeholder="Amount" value={l.qty} disabled={!editor} onChange={(e) => updLine(i, 'qty', e.target.value)} aria-label={`Amount of ingredient ${i + 1}`} style={{ ...ui.input, width: 110 }} />
              <select value={l.unit || c?.baseUnit || ''} disabled={!editor || !c} onChange={(e) => updLine(i, 'unit', e.target.value)} aria-label={`Unit of ingredient ${i + 1}`}
                style={{ ...ui.input, width: 170, ...(c && l.unit && !known ? { border: '1px solid var(--red)' } : {}) }}>
                {!c && <option value="">Unit</option>}
                {opts.map((o) => <option key={o.token} value={o.token}>{o.label}</option>)}
                {c && l.unit && !known && <option value={l.unit}>{l.unit} (not a unit this item understands)</option>}
              </select>
              {editor && <Btn onClick={() => rmLine(i)} aria-label={`Take ingredient ${i + 1} out`}>Remove</Btn>}
            </div>
          );
        })}
      </div>
      <div style={{ ...ui.row, flexWrap: 'wrap' }}>
        {editor && <Btn onClick={addLine}>+ Add ingredient</Btn>}
        {editor && <Btn kind="primary" onClick={save} disabled={saving || !madeId}>{saving ? 'Saving…' : 'Save recipe'}</Btn>}
        {recipe?.companyRef && sc.canOpen?.('recipes') && (
          <Btn kind="link" onClick={() => sc.go('recipes', { open: { recipeId: recipe.companyRef, tab: 'ingredients', siteId } })}>Open the whole recipe</Btn>
        )}
      </div>
    </div>
  );
}
