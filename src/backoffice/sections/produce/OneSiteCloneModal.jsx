// src/backoffice/sections/produce/OneSiteCloneModal.jsx
//
// 5.12.304 (owner's rule, 14 Dec 2026: no feature only for many sites): Clone for a one site company.
// The same copy the company page makes (stock_save_recipe with { recipe, lines, sites }), with the
// Sites ticks left out: the copy is on at the one site. A dish copy may be sold as a POS product that
// has no recipe yet; left empty it waits under "Recipes with no POS product yet" on the Recipes screen.
// A prep or batch copy is under Prep and makes the same made item as the recipe it copies: the box and
// the toast say so, because the prep plan would ask for that item twice until the copy makes another.

import { useState } from 'react';
import { useStore } from '../../../store';
import { stockApi } from '../../../lib/stock/stockApi';
import { cloneRequest, cloneDoneWords, cloneProblemWords, cloneMadeItemWords, sellsAsHint } from '../../../lib/stock/oneSiteRecipeTools';
import { copySteps } from '../../../lib/stock/copySteps';
import { Btn, Modal, Field, Notice, uiSv as ui } from '../stock/stockUi';

// madeName: the name of the made item the recipe produces (a prep or batch), as the screen shows it.
export default function OneSiteCloneModal({ detail, siteId, products = [], madeName = '', onDone, onClose }) {
  const showToast = useStore((s) => s.showToast);
  const recipe = detail?.recipe || {};
  const kind = recipe.kind || 'dish';
  const isDish = kind === 'dish';
  const [name, setName] = useState(`${recipe.name || 'Recipe'} (copy)`);
  const [menuId, setMenuId] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const say = (words, tone = 'success') => { try { showToast?.(words, tone); } catch { /* no toast, no harm */ } };

  const run = async () => {
    setProblem(null);
    if (!name.trim()) { setProblem('Give the copy a name.'); return; }
    if (!siteId) { setProblem('This site is not known yet. Reload the page and try again.'); return; }
    const req = cloneRequest(detail, name, siteId, menuId);
    // 5.12.304: say what stops the copy (a size with no made item yet, most often), never just "check it"
    if (!req) { setProblem(cloneProblemWords(detail, name) || 'This recipe cannot be copied yet. Reload the page and try again.'); return; }
    setBusy(true);
    const r = await stockApi.saveRecipe(req);
    const pictures = r.data?.id ? await copySteps(stockApi, detail, r.data.id) : '';
    setBusy(false);
    if (r.error || !r.data?.id) { setProblem(r.error?.message || 'The copy did not save. Try again.'); return; }
    const refused = (r.data?.sites || []).filter((s) => s.refused);
    const soldAs = menuId ? (products.find((p) => p.id === menuId)?.label || '') : '';
    if (refused.length) say(`${name.trim()} saved, but not switched on: ${refused[0].refused}`, 'warning');
    else say(cloneDoneWords(name.trim(), soldAs, { kind, madeName }), isDish ? 'success' : 'warning');
    if (pictures) say(pictures, 'warning');
    onDone?.(r.data.id);
  };

  return (
    <Modal title={`Clone ${recipe.name || 'recipe'}`} sub="A copy of this recipe with every line." onClose={busy ? () => {} : onClose} width={520}
      footer={<><span style={{ flex: 1 }} /><Btn onClick={onClose} disabled={busy}>Cancel</Btn><Btn kind="primary" onClick={run} disabled={busy}>{busy ? 'Saving…' : 'Clone'}</Btn></>}>
      <Field label="Name">
        <input value={name} onChange={(e) => setName(e.target.value)} style={ui.input} aria-label="Name" />
      </Field>
      {isDish && (
        <Field label="Sells as" hint={sellsAsHint(products.length, { clone: true })}>
          <select value={menuId} onChange={(e) => setMenuId(e.target.value)} style={ui.input} aria-label="Sells as">
            <option value="">Not yet</option>
            {products.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </Field>
      )}
      {!isDish && <Notice tone="warn">{cloneMadeItemWords(madeName)}</Notice>}
      {problem && <Notice tone="bad">{problem}</Notice>}
    </Modal>
  );
}
