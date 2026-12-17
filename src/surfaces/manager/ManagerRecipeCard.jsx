// src/surfaces/manager/ManagerRecipeCard.jsx
//
// Recipe cards on the phone (v5.11.93, multi site stock Drop 2, contract 3.6 and map 4.23). Opened
// from the Kitchen tab. Any active staff PIN at the venue opens it (as the other stock reads);
// search a product with a live recipe link (the snapshot's kitchen.recipes), tap it, and the card
// comes back through manager-approve 'stock.recipe_card' (the service role reads
// stock_recipe_card for THIS venue only). The build, the method, allergens, may contain, kcal and
// use by; never a cost or a price. Nothing is written.

import { useMemo, useState } from 'react';
import { managerApprove } from '../../lib/manager/data';
import { buildRows, cardKcalWords, useByWords as cardUseByWords, portionHeading, cardPortionWords, searchRecipes } from '../../lib/recipeCard';
import { stepsOf } from '../../lib/recipeSteps';
import { supabase } from '../../lib/supabase';
import FollowRecipe from '../../components/FollowRecipe';
import BatchLabelButton from '../../components/BatchLabelButton';
import RecipeStepsList from '../../components/RecipeStepsList';
import { ALLERGENS } from '../../data/seed';
import { Header, mono } from './ui';
import { useLayout } from './useLayout';

const box = { width: '100%', padding: '11px 12px', borderRadius: 11, border: '1px solid var(--bdr)', background: 'var(--inset, transparent)', color: 'var(--t1)', fontSize: 15, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' };
const btn = (tone = 'var(--t1)') => ({ padding: '11px 16px', borderRadius: 12, border: '1px solid var(--bdr)', cursor: 'pointer', color: tone, fontWeight: 800, fontSize: 14, fontFamily: 'inherit', background: 'transparent' });
const labelOf = (id) => ALLERGENS.find((a) => a.id === id)?.label || (id ? String(id).charAt(0).toUpperCase() + String(id).slice(1) : '');
const labels = (ids) => (Array.isArray(ids) ? ids : []).map(labelOf).filter(Boolean).join(', ');

export default function ManagerRecipeCard({ ctx, onClose }) {
  const { snap, loc } = ctx;
  const L = useLayout();
  const [pin, setPin] = useState('');
  const [pinEntry, setPinEntry] = useState('');
  const [search, setSearch] = useState('');
  const [picked, setPicked] = useState(null);   // { menu_item_id, name }
  const [card, setCard] = useState(null);
  const [busy, setBusy] = useState(false);
  const [follow, setFollow] = useState(false);   // 5.12.317: one step at a time
  const [err, setErr] = useState('');
  // 5.12.317: what is made here (batch and prep recipes) as well as what is sold
  const madeHere = snap?.kitchen?.madeRecipes; const sold = snap?.kitchen?.recipes;
  const products = useMemo(() => [
    ...(Array.isArray(madeHere) ? madeHere : []).map((r) => ({ menu_item_id: `recipe:${r.recipe_id}`, recipe_id: r.recipe_id, name: r.name, made: true })),
    ...(Array.isArray(sold) ? sold : []),
  ], [madeHere, sold]);
  const shown = useMemo(() => searchRecipes(products, search), [products, search]);

  const open = async (p) => {
    setPicked(p); setCard(null); setErr(''); setBusy(true);
    const r = await managerApprove(loc, pin, 'stock.recipe_card', p.menu_item_id);
    setBusy(false);
    if (!r?.ok) { setErr(r?.error || 'Could not read the recipe card'); return; }
    if (!r.card) { setErr('No recipe card for this product yet.'); return; }
    setCard(r.card);
  };

  if (!pin) {
    return (
      <div style={L.s.page2}>
        <Header title="Recipe cards" sub="Staff PIN" />
        <div className="sv-glass" style={{ padding: 16, marginTop: 12, display: 'grid', gap: 10, ...L.s.span }}>
          <div style={{ fontSize: 13, color: 'var(--t3)' }}>Type your PIN to see the recipe cards for this venue.</div>
          <input type="password" inputMode="numeric" autoComplete="off" value={pinEntry} onChange={(e) => setPinEntry(e.target.value.replace(/\D/g, '').slice(0, 8))} placeholder="PIN" style={{ ...box, ...mono, letterSpacing: '.2em' }} />
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={() => pinEntry && setPin(pinEntry)} disabled={!pinEntry} style={{ ...btn('var(--acc)'), flex: 1 }}>Continue</button>
            <button onClick={onClose} style={btn('var(--t3)')}>Back</button>
          </div>
        </div>
      </div>
    );
  }

  if (picked) {
    const rows = buildRows(card);
    const steps = stepsOf(card);
    const kcal = cardKcalWords(card);
    const useBy = cardUseByWords(card);
    return (
      <div style={L.s.page2}>
        <Header title={card?.name || picked.name} sub={cardPortionWords(card) || 'Recipe card'} />
        <div className="sv-glass" style={{ padding: 16, marginTop: 12, display: 'grid', gap: 14, ...L.s.span }}>
          {busy && <div style={{ fontSize: 13, color: 'var(--t3)' }}>Loading the recipe card.</div>}
          {err && <div style={{ fontSize: 13, color: 'var(--red)' }}>{err}</div>}
          {card && (
            <>
              <div>
                <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.08em', ...mono }}>{portionHeading(card)}</div>
                {rows.length === 0 && <div style={{ fontSize: 13, color: 'var(--t3)', marginTop: 6 }}>No lines on this recipe.</div>}
                {rows.map((r, i) => (
                  <div key={i} style={{ display: 'flex', gap: 12, alignItems: 'baseline', padding: '7px 0', borderBottom: '1px solid var(--bdr)' }}>
                    <span style={{ ...mono, fontSize: 13, fontWeight: 800, color: 'var(--acc)', minWidth: 72, textAlign: 'right', flex: 'none' }}>{r.words}</span>
                    <span style={{ fontSize: 14, color: 'var(--t1)', flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>{r.name}</span>
                  </div>
                ))}
              </div>
              <div>
                <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.08em', ...mono }}>Steps</div>
                {steps.length === 0 && <div style={{ fontSize: 13, color: 'var(--t3)', marginTop: 6 }}>{card.restricted ? 'The steps are kept by the kitchen that makes this.' : 'No steps written yet.'}</div>}
                {steps.length > 0 && (
                  <div style={{ marginTop: 8, display: 'grid', gap: 14 }}>
                    <RecipeStepsList steps={steps} size={16} />
                    <button onClick={() => setFollow(true)} style={{ ...btn('var(--t1)'), minHeight: 48, fontSize: 16 }}>Step by step</button>
                  </div>
                )}
                {follow && <FollowRecipe client={supabase} locationId={loc} menuItemId={picked.made ? null : picked.menu_item_id} recipeId={picked.recipe_id || null} title={card.name} making={cardPortionWords(card)} onClose={() => setFollow(false)} />}
              </div>
              <div style={{ display: 'grid', gap: 4, fontSize: 13, color: 'var(--t2)' }}>
                <div style={{ fontWeight: 700, color: 'var(--orn, #b45309)' }}>Allergens: {labels(card.allergens) || 'none'}</div>
                {Array.isArray(card.may_contain) && card.may_contain.length > 0 && <div>May contain: {labels(card.may_contain)}</div>}
                {kcal && <div>{kcal} a portion</div>}
                {useBy && <div>{useBy}</div>}
                <div style={{ color: 'var(--t3)' }}>{card.signed_off ? 'Allergens checked at this site.' : 'Allergens not checked at this site yet.'}</div>
              </div>
              {/* 5.12.318: a batch label for what is made here, as if it were made now */}
              {picked.made && <div style={{ display: 'flex', flexWrap: 'wrap' }}><BatchLabelButton client={supabase} locationId={loc} recipeId={picked.recipe_id} name={card.name || picked.name} /></div>}
            </>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button onClick={() => { setPicked(null); setCard(null); setErr(''); }} style={{ ...btn('var(--t1)'), flex: 1 }}>Another recipe</button>
            <button onClick={onClose} style={btn('var(--t3)')}>Back to Kitchen</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={L.s.page2}>
      <Header title="Recipe cards" sub={`${products.length} recipe${products.length === 1 ? '' : 's'}`} />
      <div className="sv-glass" style={{ padding: 16, marginTop: 12, display: 'grid', gap: 10, ...L.s.span }}>
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search a recipe" style={box} autoFocus />
        {products.length === 0 && <div style={{ fontSize: 13, color: 'var(--t3)' }}>No recipe at this venue yet.</div>}
        {products.length > 0 && shown.length === 0 && <div style={{ fontSize: 13, color: 'var(--t3)' }}>Nothing matches.</div>}
        <div style={{ display: 'grid', gap: 6 }}>
          {shown.map((p) => (
            <button key={p.menu_item_id} onClick={() => open(p)} className="sv-glass"
              style={{ textAlign: 'left', padding: '12px 14px', borderRadius: 12, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t1)', fontWeight: 700, fontSize: 14, fontFamily: 'inherit', minHeight: 44, width: '100%' }}>
              {p.name}{p.made && <span style={{ marginLeft: 8, fontWeight: 500, color: 'var(--t3)' }}>made here</span>}
            </button>
          ))}
        </div>
        {err && <div style={{ fontSize: 13, color: 'var(--red)' }}>{err}</div>}
        <button onClick={onClose} style={btn('var(--t3)')}>Back to Kitchen</button>
      </div>
    </div>
  );
}
