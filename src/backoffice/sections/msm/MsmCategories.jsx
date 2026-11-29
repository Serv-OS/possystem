// src/backoffice/sections/msm/MsmCategories.jsx
//
// MULTI SITE MENU, 5.12.145: THE CATEGORIES TAB. Peter, 28 Nov 2026: "its almost like we need a
// way to remove and manage categories better". One place for every category of the Multi site
// menu, at every site: rename, merge into another, remove, and bring a removed one back.
//
// His answers (lib/msm/msmEdit.js has the rules, this file only draws them):
//   * removing a category that still has products: "You still have products in this category.
//     Move them before deleting." (Merge into moves them for you);
//   * the same name never twice (a new one, a rename, a bring back, and a site's own copy brought
//     in all refuse or combine);
//   * a site's own Back Office cannot delete a category managed here ("lock it").
// On publish a removed category comes off every site's menus, and a site's copy with nothing
// left in it is deleted there, so it is gone from every list (msmPlan spareCategories).

import { useMemo, useState } from 'react';
import { categoryRows, categoryRemoveChange, categoryBringBackChange, categoryMergeChanges, categoryRenameChange, productsInCategory } from '../../../lib/msm/msmEdit';
import { menuKeysOf, menuKeysWords, hasExtraMenus } from '../../../../supabase/functions/_shared/msmMenus.js';
import { Btn, Pill, Notice } from './msmUi';
import { ui } from './msmStyle';
import { useConfirm } from './useConfirm';

const nameKey = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

export default function MsmCategories({ ctx, eff, live, sites, stage, editable, setNote, setTab }) {
  const central = eff || live;
  const rows = useMemo(() => categoryRows(central), [central]);
  const liveRows = rows.filter((r) => !r.archived);
  const removed = rows.filter((r) => r.archived);
  const cats = useMemo(() => new Map((central?.categories || []).map((c) => [c.id, c])), [central]);
  const [renaming, setRenaming] = useState(null);       // { id, value }
  const [merging, setMerging] = useState(null);         // { id, into }
  const [busy, setBusy] = useState(false);
  const [confirm, confirmDialog] = useConfirm();
  const say = (words, tone = 'warn') => setNote?.({ tone, text: words });

  // Two live categories with one name in one place (made before 5.12.145, or by two sites).
  const twins = useMemo(() => {
    const seen = new Map();
    const out = [];
    for (const r of liveRows) {
      const k = `${r.category.parent_id || ''}|${nameKey(r.category.label)}`;
      if (seen.has(k)) out.push([seen.get(k), r.category]); else seen.set(k, r.category);
    }
    return out;
  }, [liveRows]);

  const run = async (changes, done) => {
    setBusy(true);
    const r = await stage(changes, { done, undo: true });
    setBusy(false);
    return r;
  };
  const rename = async () => {
    const r = categoryRenameChange(ctx, renaming.id, renaming.value);
    if (r.words) { say(r.words); return; }
    setRenaming(null);
    if (r.change) await run([r.change], `The category is renamed to ${r.change.after.label} in the draft. Every site gets the new name when you publish.`);
  };
  const remove = async (c) => {
    const r = categoryRemoveChange(ctx, c.id);
    if (r.words) { say(r.words); return; }
    if (!r.change) return;
    const yes = await confirm({
      title: `Remove ${c.label}?`,
      words: `When you publish, ${c.label} comes off the menus at every site, and each site's copy is deleted there, so it is gone from every list. It is empty, so no product changes. You can bring it back from Removed until then, and after.`,
      yes: 'Remove it', no: 'Keep it',
    });
    if (yes) await run([r.change], `${c.label} is removed in the draft. Publish to take it off every site.`);
  };
  const bringBack = async (c) => {
    const r = categoryBringBackChange(ctx, c.id);
    if (r.words) { say(r.words); return; }
    if (r.change) await run([r.change], `${c.label} is back in the draft. Publish to put it back at the sites.`);
  };
  const merge = async () => {
    const from = cats.get(merging.id);
    const into = cats.get(merging.into);
    if (!from || !into) return;
    const r = categoryMergeChanges(ctx, from.id, into.id);
    if (r.words) { say(r.words); return; }
    const yes = await confirm({
      title: `Merge ${from.label} into ${into.label}?`,
      words: `${r.moved ? `${r.moved} product${r.moved === 1 ? '' : 's'} move${r.moved === 1 ? 's' : ''} from ${from.label} into ${into.label}, then ` : ''}${from.label} is removed. Nothing reaches the sites until you publish.`,
      yes: 'Merge', no: 'Cancel',
    });
    if (!yes) return;
    setMerging(null);
    await run(r.changes, `${from.label} is merged into ${into.label} in the draft${r.moved ? ` (${r.moved} product${r.moved === 1 ? '' : 's'} moved)` : ''}.`);
  };

  const menuWords = (c) => {
    if (!hasExtraMenus(central?.menu)) return '';
    const top = c.parent_id ? null : c;
    return top ? menuKeysWords(menuKeysOf(top, cats, central?.menu), central?.menu) : '';
  };
  // A category can merge into any other live one, never one under itself.
  const underIt = (id, maybeChild) => { let p = cats.get(maybeChild)?.parent_id, n = 0; while (p && n++ < 20) { if (p === id) return true; p = cats.get(p)?.parent_id; } return false; };

  return (
    <div style={{ display: 'grid', gap: 16 }} data-testid="msm-categories">
      {confirmDialog}
      <div style={ui.card}>
        <div style={{ ...ui.h2, marginBottom: 4 }}>Categories</div>
        <div style={{ fontSize: 13, fontWeight: 650, marginBottom: 4 }}>Every category of the Multi site menu, at every site. Rename, merge or remove one here.</div>
        <div style={{ ...ui.sub, marginBottom: 12 }}>A site cannot delete these in its own Back Office. Removing one takes it off every site when you publish, and deletes each site's copy there. To add a category, use Add on the Products tab.</div>
        {twins.length > 0 && (
          <div style={{ marginBottom: 12 }} data-testid="msm-category-twins">
            <Notice tone="warn">
              <strong>{twins.length === 1 ? 'Two categories have the same name' : `${twins.length} names are used twice`}:</strong> {twins.map(([a]) => a.label).join(', ')}. Use Merge into on one of them to make it one category.
            </Notice>
          </div>
        )}
        {!liveRows.length && <div style={ui.sub}>No categories yet.</div>}
        {liveRows.map((r) => {
          const c = r.category;
          const isRenaming = renaming?.id === c.id;
          const isMerging = merging?.id === c.id;
          const mw = menuWords(c);
          return (
            <div key={c.id} data-testid="msm-category-row" style={{ padding: '9px 0 9px', paddingLeft: r.depth * 18, borderTop: '1px solid var(--bdr)' }}>
              <div style={{ ...ui.row, flexWrap: 'wrap' }}>
                {isRenaming ? (
                  <>
                    <input autoFocus aria-label={`New name for ${c.label}`} style={{ ...ui.input, flex: 1, minWidth: 160 }} maxLength={80} value={renaming.value}
                      onChange={(e) => setRenaming({ id: c.id, value: e.target.value })}
                      onKeyDown={(e) => { if (e.key === 'Enter') rename(); else if (e.key === 'Escape') setRenaming(null); }} />
                    <Btn small kind="primary" disabled={busy} onClick={rename}>Save</Btn>
                    <Btn small kind="link" onClick={() => setRenaming(null)}>Cancel</Btn>
                  </>
                ) : (
                  <>
                    <div style={{ flex: 1, minWidth: 140 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 700 }}>{r.depth ? '↳ ' : ''}{c.label}</div>
                      <div style={{ fontSize: 12, color: 'var(--t3)' }}>
                        {r.products} product{r.products === 1 ? '' : 's'}{r.kids ? ` · ${r.kids} sub categor${r.kids === 1 ? 'y' : 'ies'}` : ''} · at {r.sites} of {sites.length} site{sites.length === 1 ? '' : 's'}{mw ? ` · on ${mw}` : ''}
                      </div>
                    </div>
                    {editable && (
                      <>
                        <Btn small kind="link" data-testid="msm-category-tab-rename" onClick={() => setRenaming({ id: c.id, value: c.label })}>Rename</Btn>
                        <Btn small kind="link" data-testid="msm-category-tab-merge" onClick={() => setMerging(isMerging ? null : { id: c.id, into: '' })}>Merge into</Btn>
                        <Btn small kind="link" data-testid="msm-category-tab-remove" disabled={busy} title={r.products ? 'You still have products in this category. Move them, or merge it into another, first.' : undefined} onClick={() => remove(c)}>Remove</Btn>
                      </>
                    )}
                  </>
                )}
              </div>
              {isMerging && (
                <div style={{ ...ui.row, marginTop: 8, flexWrap: 'wrap' }} data-testid="msm-category-merge-pick">
                  <span style={{ fontSize: 12.5 }}>Move everything in {c.label} into</span>
                  <select aria-label={`Merge ${c.label} into`} style={{ ...ui.input, width: 'auto', minWidth: 180 }} value={merging.into} onChange={(e) => setMerging({ id: c.id, into: e.target.value })}>
                    <option value="">Pick a category</option>
                    {liveRows.filter((x) => x.category.id !== c.id && !underIt(c.id, x.category.id)).map((x) => (
                      <option key={x.category.id} value={x.category.id}>{x.depth ? '  ↳ ' : ''}{x.category.label}{nameKey(x.category.label) === nameKey(c.label) ? ' (same name)' : ''}</option>
                    ))}
                  </select>
                  <Btn small kind="primary" disabled={!merging.into || busy} onClick={merge}>Merge</Btn>
                  <Btn small kind="link" onClick={() => setMerging(null)}>Cancel</Btn>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {removed.length > 0 && (
        <div style={ui.card} data-testid="msm-categories-removed">
          <div style={{ ...ui.h2, marginBottom: 4 }}>Removed</div>
          <div style={{ ...ui.sub, marginBottom: 10 }}>Taken off every site. Bring one back to put it back on the menus when you publish.</div>
          {removed.map((r) => (
            <div key={r.category.id} style={{ ...ui.row, padding: '7px 0', borderTop: '1px solid var(--bdr)' }}>
              <div style={{ flex: 1, fontSize: 13, color: 'var(--t2)' }}>{r.category.label}</div>
              {productsInCategory(central, r.category.id).length > 0 && <Pill tone="warn">has products</Pill>}
              {editable && <Btn small kind="link" data-testid="msm-category-bring-back" disabled={busy} onClick={() => bringBack(r.category)}>Bring back</Btn>}
            </div>
          ))}
        </div>
      )}
      {setTab && <div style={ui.sub}>Products are moved one at a time on the Products tab, or all at once with Merge into.</div>}
    </div>
  );
}
