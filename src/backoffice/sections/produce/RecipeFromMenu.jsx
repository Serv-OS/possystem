// src/backoffice/sections/produce/RecipeFromMenu.jsx
//
// 5.12.318: the Dishes and Prep tabs of the Recipes list, for one site (a one site company, or one site picked
// in a many sites company). They are the older one site screen's two lists, kept: every POS product with its
// recipe or "No recipe yet", and every prep with the item it makes.
//
//   Dishes   press a product with no recipe and a new one opens with the name typed and the product linked;
//            press one that has a recipe and it opens on its ingredients. Under them, the recipes sold as no
//            POS product yet (a copy or a size starts there).
//   Prep     batch and prep recipes, the item each makes, and what one of it costs.
// A recipe with no company record yet (made while the venue was in no company) is joined to it when it opens.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { stockApi } from '../../../lib/stock/stockApi';
import { money } from '../../../lib/currency';
import { costRecipeWith } from '../../../lib/stock/recipes';
import { gpPct } from '../../../lib/stock/costing';
import { costWords, pctWords } from '../../../lib/stock/recipeRules';
import { costingDraft, unlinkedDishes, readRecipeTools, toolsWaitWords } from '../../../lib/stock/oneSiteRecipeTools';
import { unitCostWords, unpricedCount } from '../../../lib/stock/recipeLiveCost';
import { Btn, Segmented, TableWrap, Th, Td, ShowMore, ErrorLine, EmptyLine, uiSv as ui } from '../stock/stockUi';
import usePortionsRule from './usePortionsRule';

const PAGE = 200;
const linkBtn = { background: 'none', border: 'none', padding: '10px 0', minHeight: 44, color: 'var(--t1)', fontWeight: 700, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', fontSize: 17 };
const grey = { color: 'var(--t3)' };
const card = { ...ui.card, padding: '4px 16px' };
/** '1 has no price' in red beside a recipe whose cost leaves an ingredient out. */
function NoPrice({ recipe, ctx }) {
  const n = unpricedCount(recipe, ctx);
  return n ? <div style={{ fontSize: 15, color: 'var(--red)' }}>{n} {n === 1 ? 'has' : 'have'} no price</div> : null;
}
const linesWords = (r) => `${r.lines.length} ingredient${r.lines.length === 1 ? '' : 's'}`;

/** Open a site recipe by its company record, joining it to its company first when it has none. */
function useOpenRecipe(onOpen, siteId) {
  const showToast = useStore((s) => s.showToast);
  const [opening, setOpening] = useState(null);
  const joins = useRef(new Map());
  const open = async (r, tab = 'ingredients') => {
    if (r.companyRef) { onOpen(r.companyRef, { tab, siteId }); return; }
    if (opening) return;
    setOpening(r.id);
    const ans = await readRecipeTools(stockApi, r.id, { joins: joins.current });
    setOpening(null);
    if (ans.failed) showToast?.(toolsWaitWords('error', ans.why), 'error');
    else onOpen(ans.data.recipe.id, { tab, siteId });
  };
  return { open, opening };
}

/** kept: { q, show, at } held by the list while a recipe is open, so going back lands on the same row. */
export function RecipeDishes({ site, editor, currency, target = null, kept = {}, onKeep, onOpen }) {
  const [q, setQ] = useState(kept.q || '');
  const [show, setShow] = useState(kept.show || 'all');   // all | none
  const [count, setCount] = useState(PAGE);
  const { open, opening } = useOpenRecipe(onOpen, site.siteId);
  const yieldLive = usePortionsRule();
  const at = useRef(kept.at || null);
  const row = useRef(null);
  const rowsReady = site.ready && site.products.length > 0;
  useEffect(() => { if (rowsReady && at.current) { at.current = null; row.current?.scrollIntoView?.({ block: 'center' }); } }, [rowsReady]);

  const text = q.trim().toLowerCase();
  const shown = useMemo(() => site.products.filter((p) => (show === 'all' || !p.recipe) && (!text || p.name.toLowerCase().includes(text))), [site.products, show, text]);
  const unlinked = useMemo(() => unlinkedDishes(site.recipes).filter((r) => !text || String(r.name || '').toLowerCase().includes(text)), [site.recipes, text]);
  const go = (id, fn) => { onKeep?.({ q, show, at: id }); fn(); };
  const press = (p) => go(p.id, () => {
    if (p.recipe) open(p.recipe);
    else onOpen('new', { tab: 'details', siteId: site.siteId, start: { menuItem: { id: p.id, name: p.name } } });
  });
  // the row gone back to may be past the first page
  const lastAt = kept.at ? shown.findIndex((p) => p.id === kept.at) : -1;
  const rows = shown.slice(0, Math.max(count, lastAt + 1));

  if (!site.ready) return site.error ? <div style={{ display: 'grid', gap: 10, justifyItems: 'start' }}><ErrorLine error={site.error} /><Btn kind="soft" onClick={site.reload}>Try again</Btn></div> : <div style={card}><EmptyLine>Loading…</EmptyLine></div>;
  return (
    <>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', margin: '0 0 12px' }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search POS products" aria-label="Search POS products" style={{ ...ui.input, width: 300, maxWidth: '100%' }} />
        <Segmented value={show} onChange={setShow} options={[{ value: 'all', label: 'All' }, { value: 'none', label: `No recipe yet (${site.free.length})` }]} />
      </div>
      {site.error && <div style={{ marginBottom: 12 }}><ErrorLine error={site.error} /></div>}
      {!shown.length ? <div style={card}><EmptyLine>{!site.products.length ? 'No POS products found. Add them in Menu manager first.' : show === 'none' && !text ? 'Every POS product has a recipe.' : 'No POS product matches.'}</EmptyLine></div> : (
        <TableWrap>
          <thead><tr><Th>POS product</Th><Th right>Price</Th><Th right>Cost</Th><Th right>GP %</Th><Th>Recipe</Th></tr></thead>
          <tbody>
            {rows.map((p) => {
              const c = p.recipe ? costRecipeWith(costingDraft(p.recipe, yieldLive), site.ctx, p.recipe.recipeType === 'MENU' ? 'dine-in' : null) : null;
              const plate = c && !c.error && p.recipe.lines.length ? c.plateCost : null;
              const gp = plate != null ? gpPct(site.netOf(p.id), plate) : null;
              const aim = p.recipe?.gpTargetPct ?? target;
              return (
                <tr key={p.id} ref={p.id === kept.at ? row : undefined}>
                  <Td strong><button type="button" style={linkBtn} disabled={(!p.recipe && !editor) || !!opening} onClick={() => press(p)}>{p.name}</button></Td>
                  <Td right num>{p.price != null ? money(p.price, currency) : <span style={grey}>None</span>}</Td>
                  <Td right num>{plate != null ? costWords(plate, currency) : ''}</Td>
                  <Td right num>{gp != null ? <span style={{ color: aim != null && gp < aim ? 'var(--red)' : 'var(--t1)' }}>{pctWords(gp)}</span> : ''}</Td>
                  <Td>
                    {p.recipe ? <span style={{ color: 'var(--grn)' }}>{opening === p.recipe.id ? 'Opening…' : linesWords(p.recipe)}<NoPrice recipe={p.recipe} ctx={site.ctx} /></span>
                      : editor ? <Btn small kind="soft" onClick={() => press(p)}>Add a recipe</Btn> : <span style={grey}>No recipe yet</span>}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </TableWrap>
      )}
      <div style={{ marginTop: 10 }}><ShowMore next={shown.length > rows.length} onMore={() => setCount(rows.length + PAGE)} /></div>

      {unlinked.length > 0 && (
        <div style={{ marginTop: 20 }}>
          <h2 style={ui.h2}>Recipes with no POS product yet</h2>
          <TableWrap>
            <tbody>
              {unlinked.map((r) => (
                <tr key={r.id}>
                  <Td strong><button type="button" style={linkBtn} disabled={!!opening} onClick={() => go(null, () => open(r))}>{r.name}</button></Td>
                  <Td grey>{linesWords(r)}</Td>
                  <Td right>{editor && <Btn small kind="soft" disabled={!!opening} onClick={() => go(null, () => open(r, 'sites'))}>Pick the POS product</Btn>}</Td>
                </tr>
              ))}
            </tbody>
          </TableWrap>
        </div>
      )}
    </>
  );
}

export function RecipePreps({ site, editor, currency, onOpen }) {
  const [q, setQ] = useState('');
  const { open, opening } = useOpenRecipe(onOpen, site.siteId);
  const text = q.trim().toLowerCase();
  const rows = useMemo(() => site.recipes.filter((r) => r.recipeType !== 'MENU' && (!text || String(r.name || '').toLowerCase().includes(text))), [site.recipes, text]);
  if (!site.ready) return site.error ? <div style={{ display: 'grid', gap: 10, justifyItems: 'start' }}><ErrorLine error={site.error} /><Btn kind="soft" onClick={site.reload}>Try again</Btn></div> : <div style={card}><EmptyLine>Loading…</EmptyLine></div>;
  return (
    <>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', margin: '0 0 12px' }}>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search prep recipes" aria-label="Search prep recipes" style={{ ...ui.input, width: 300, maxWidth: '100%' }} />
        {editor && <Btn kind="soft" onClick={() => onOpen('new', { tab: 'details', siteId: site.siteId, start: { kind: 'prep' } })}>+ New prep recipe</Btn>}
      </div>
      {site.error && <div style={{ marginBottom: 12 }}><ErrorLine error={site.error} /></div>}
      {!rows.length ? <div style={card}><EmptyLine>{text ? 'No prep recipe matches.' : 'No prep recipes yet. A prep recipe makes an item you keep in stock, like a sauce or a dough.'}</EmptyLine></div> : (
        <TableWrap>
          <thead><tr><Th>Recipe</Th><Th>Makes</Th><Th right>Cost</Th><Th>Ingredients</Th></tr></thead>
          <tbody>
            {rows.map((r) => {
              const c = r.lines.length ? costRecipeWith(costingDraft(r), site.ctx) : null;
              return (
                <tr key={r.id}>
                  <Td strong><button type="button" style={linkBtn} disabled={!!opening} onClick={() => open(r, r.outputItemId ? 'ingredients' : 'details')}>{r.name}</button></Td>
                  <Td>{r.outputItemId ? `${r.yieldQty} ${r.yieldUnit || 'each'} of ${site.ctx.itemsById[r.outputItemId]?.name || 'an item'}` : <span style={{ color: 'var(--amber, #F5A623)' }}>No made item yet: open it and pick one</span>}</Td>
                  <Td right num>{c && !c.error && c.totalCost > 0 && r.yieldQty > 0 ? unitCostWords(c.totalCost / r.yieldQty, r.yieldUnit, currency) : ''}</Td>
                  <Td>{opening === r.id ? 'Opening…' : r.lines.length}<NoPrice recipe={r} ctx={site.ctx} /></Td>
                </tr>
              );
            })}
          </tbody>
        </TableWrap>
      )}
    </>
  );
}
