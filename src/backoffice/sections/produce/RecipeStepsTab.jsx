// src/backoffice/sections/produce/RecipeStepsTab.jsx
//
// Step by step recipes (5.12.317, database 20270202a): the Steps of one recipe, on the company recipe page
// (a tab) and on the one site Recipes screen (a tool under the recipe). The same component for both.
//
//   Each step      words, and a photo or a video (choose a file, take a photo, or drop one on the step)
//   Headings       Prep, Cook, Cool, Store: "+ Add a heading"
//   Order          drag the handle with a finger or a mouse, or use the arrow keys on it
//   Typing         Enter starts the next step (in the middle it makes two); Shift and Enter a new line;
//                  several lines pasted become several steps
//   Save           one press for the lot (stock_save_recipe_steps), against the version that was read. When
//                  somebody saved first, nothing is overwritten: these steps stay on screen and it says so.
//   Not saved      what is typed is kept in this browser tab (stepsDraft.js) and put back if the page is left
//   See it as the kitchen does   FollowRecipe with the steps as they are on screen, saved or not.
//
// Who may change them: who may change the recipe. Everyone else sees the list. A photo is uploaded when it
// is picked, and joins the recipe when the steps are saved.

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { supabase } from '../../../lib/supabase';
import { stockApi } from '../../../lib/stock/stockApi';
import { Btn, Notice, EmptyLine, uiSv as ui } from '../stock/stockUi';
import { Icon } from '../../../components/ServOSIcons';
import FollowRecipe from '../../../components/FollowRecipe';
import RecipeStepsList from '../../../components/RecipeStepsList';
import { uploadMedia, mediaLinks } from '../../../lib/recipeMedia';
import { dropStepsDraft, keepStepsDraft, readStepsDraft } from '../../../lib/stepsDraft';
import {
  addAfter, changeAt, cleanSteps, copyAt, mediaPaths, moveTo, newStep, pasteAt, removeAt, sameSteps, splitAt, stepRows, stepsOf, stepsProblem, stepsSummary,
} from '../../../lib/recipeSteps';

const CSS = `
.steps-list{display:grid;gap:10px;margin:0;padding:0;list-style:none}
.step-row{display:grid;grid-template-columns:48px 40px minmax(0,1fr) 168px auto;gap:10px;align-items:start;padding:12px;border:1px solid var(--bdr);border-radius:16px;background:var(--bg1)}
.step-row.head{grid-template-columns:48px minmax(0,1fr) auto;align-items:center;background:transparent;border-color:transparent;padding:12px 12px 0}
.step-row.lift{border-color:var(--acc);box-shadow:var(--sh2);position:relative;z-index:2}
.step-row.over{border-color:var(--acc);border-style:dashed}
.step-n{min-height:48px;display:grid;place-items:center;font-size:20px;font-weight:700;color:var(--t2);font-variant-numeric:tabular-nums}
.step-box{width:100%;box-sizing:border-box;min-height:96px;resize:none;overflow:hidden;padding:12px 14px;border-radius:12px;border:1px solid var(--bdr2);background:var(--bg);color:var(--t1);font:inherit;font-size:17px;line-height:1.5}
input.step-box{min-height:48px;font-size:20px;font-weight:700}
.step-icon{width:48px;height:48px;min-height:48px!important;display:grid;place-items:center;border-radius:12px;border:1px solid transparent;background:transparent;color:var(--t2);cursor:pointer;padding:0}
.step-icon:hover{background:var(--bg3);color:var(--t1)}
.step-grip{cursor:grab;touch-action:none}
.step-grip:active{cursor:grabbing}
.step-tools{display:flex}
.step-pic{position:relative;width:168px;height:96px;border-radius:12px;overflow:hidden;border:1px dashed var(--bdr2);background:transparent;color:var(--t2);display:grid;place-items:center;text-align:center;font:inherit;font-size:15px;line-height:1.3;cursor:pointer;padding:0 10px;box-sizing:border-box}
label.step-pic:hover,label.step-pic:focus-within{border-color:var(--acc);color:var(--t1)}
.step-pic.full{border-style:solid;padding:0;cursor:default}
.step-pic.full img,.step-pic.full video{width:100%;height:100%;object-fit:cover;display:block}
.step-off{position:absolute;right:4px;top:4px;width:40px;height:40px;min-height:40px!important;padding:0;display:grid;place-items:center;border:0;border-radius:12px;background:rgba(10,14,12,.62);color:#fff;cursor:pointer}
.step-off:hover{background:rgba(10,14,12,.85)}
.step-pic .mark{position:absolute;left:8px;bottom:8px;color:#fff;filter:drop-shadow(0 1px 3px rgba(0,0,0,.7))}
.step-row :is(button,input,textarea,label):focus-visible,.step-pic:focus-within{outline:3px solid var(--acc);outline-offset:1px}
.step-file{position:absolute;inset:0;opacity:0;width:100%;height:100%;cursor:pointer;font-size:0}
.step-save{position:sticky;bottom:16px;z-index:3;display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap;margin-top:16px;padding:12px 12px 12px 20px;border-radius:16px;background:var(--bg1);border:1px solid var(--acc);box-shadow:var(--sh2)}
.steps-wrap{container-type:inline-size}
@container (max-width:820px){
  .step-row{grid-template-columns:44px 32px minmax(0,1fr) 150px 48px}
  .step-row.head{grid-template-columns:44px minmax(0,1fr) auto}
  .step-row:not(.head) .step-tools{flex-direction:column}
  .step-pic{width:150px}
}
@container (max-width:600px){
  .step-row:not(.head){grid-template-columns:44px 1fr auto;gap:6px;padding:10px}
  .step-row:not(.head) .step-n{place-items:center start}
  .step-row:not(.head) :is(.step-words,.step-media){grid-column:1 / -1}
  .step-row:not(.head) .step-words{grid-row:2}
  .step-row:not(.head) .step-media{grid-row:3}
  .step-row:not(.head) .step-tools{flex-direction:row;grid-column:3;grid-row:1}
  .step-row.head{gap:6px;padding:10px 10px 0}
  .step-pic{width:100%;height:56px}
  .step-pic.full{height:auto;aspect-ratio:16/10}
}
`;

/** A box that is always as tall as its words. */
function Words({ value, onChange, focusMe, onFocused, ...rest }) {
  const ref = useRef(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || el.tagName !== 'TEXTAREA') return undefined;
    const fit = () => { el.style.height = 'auto'; el.style.height = `${el.scrollHeight + 2}px`; };
    fit();
    if (typeof ResizeObserver !== 'function') return undefined;
    let w = el.clientWidth;
    const ro = new ResizeObserver(() => { if (el.clientWidth !== w) { w = el.clientWidth; fit(); } });
    ro.observe(el);
    return () => ro.disconnect();
  }, [value]);
  useEffect(() => {
    if (!focusMe) return;
    const el = ref.current;
    el?.focus(); el?.setSelectionRange?.(0, 0);
    el?.scrollIntoView?.({ block: 'nearest' });
    onFocused?.();
  }, [focusMe, onFocused]);
  return rest.heading
    ? <input ref={ref} className="step-box" value={value} readOnly={rest.readOnly} maxLength={80} placeholder="Heading, like Cook or Cool" aria-label="Heading" onChange={(e) => onChange(e.target.value)} onKeyDown={rest.onKeyDown} />
    : <textarea ref={ref} className="step-box" rows={1} value={value} readOnly={rest.readOnly} aria-label={rest['aria-label']} placeholder={rest.placeholder} onChange={(e) => onChange(e.target.value)} onKeyDown={rest.onKeyDown} onPaste={rest.onPaste} />;
}

/** The photo or video of one step: pick one, see it, or take it off. */
function Picture({ step, n, url, busy, part, locked, onFile, onRemove }) {
  if (busy) return <div className="step-pic" role="status">{busy !== 'video' ? 'Adding the photo' : part > 0 && part < 1 ? `Making the video smaller: ${Math.round(part * 100)}%` : 'Adding the video'}</div>;
  if (!step.media) {
    return (
      <label className="step-pic">
        <span style={{ display: 'inline-flex', gap: 8, alignItems: 'center' }}><Icon name="addImage" size={20} />Add a photo or video</span>
        <input type="file" className="step-file" disabled={locked} accept="image/*,video/mp4,video/quicktime,video/webm" aria-label={`Photo or video for step ${n}`}
          onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }} />
      </label>
    );
  }
  return (
    <div className="step-pic full">
      {!url ? <span>{step.media.type === 'video' ? 'Video added' : 'Photo added'}</span>
        : step.media.type === 'video' ? <><video src={url} muted playsInline preload="metadata" aria-label={`Video of step ${n}`} /><Icon name="play" size={28} className="mark" /></>
          : <img src={url} alt={`Step ${n}`} />}
      {!locked && <button type="button" className="step-off" onClick={onRemove} title="Take it off" aria-label={`Take the ${step.media.type === 'video' ? 'video' : 'photo'} off step ${n}`}><Icon name="close" size={18} /></button>}
    </div>
  );
}

/**
 * detail     the company read of the recipe (stock_recipe_detail), with steps_version
 * siteId     the site whose card See it as the kitchen does reads
 * waits      one site: the recipe on screen holds changes that are not saved, so the steps wait for them
 * onSaved    after a save (the page reads the recipe again); onDirty(bool) so the page can ask before it leaves;
 *            onSaving(bool) while a save and that read run
 */
export default function RecipeStepsTab({ detail, editable = false, siteId = null, waits = false, onSaved, onDirty, onSaving }) {
  const showToast = useStore((s) => s.showToast);
  const say = (words, tone = 'success') => { try { showToast?.(words, tone); } catch { /* no toast, no harm */ } };
  const recipe = detail?.recipe || {};
  const server = useMemo(() => stepsOf(detail?.recipe), [detail]);
  const ready = detail?.steps_version != null;   // a database before 20270202a has no steps to save
  // steps typed here before and not saved (another page was opened, the tab was reloaded) come back
  const [back] = useState(() => { const d = editable && ready ? readStepsDraft(recipe.id) : null; return d && !sameSteps(d.steps, server) ? d : null; });
  const [steps, setSteps] = useState(back?.steps || server);
  const [base, setBase] = useState({ steps: server, version: back?.version ?? detail?.steps_version ?? null });
  const [restored, setRestored] = useState(!!back);
  const [busy, setBusy] = useState({});          // step id -> 'image' | 'video' while its file goes up
  const [parts, setParts] = useState({});        // step id -> how much of its video has been made smaller
  const [clash, setClash] = useState(null);      // somebody saved first: { by, version }
  const [urls, setUrls] = useState({});
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState('');
  const [focus, setFocus] = useState(null);
  const [drag, setDrag] = useState(null);        // the id being dragged
  const [over, setOver] = useState(null);        // a file held over this step
  const [look, setLook] = useState(false);
  const [told, setTold] = useState('');          // a move, said for a screen reader
  const rowsRef = useRef(null);
  const latest = useRef(steps);
  const uploading = Object.keys(busy).length > 0;
  const changed = !sameSteps(steps, base.steps);
  const dirty = changed || uploading;            // a file on its way up is work not saved yet
  useEffect(() => { latest.current = steps; }, [steps]);

  // the recipe was read again: take its steps, unless there are changes here that are not saved. Those stay;
  // when only the rest of the recipe moved on, they go on top of the new version.
  const [seen, setSeen] = useState(detail);
  if (seen !== detail) {
    setSeen(detail);
    const version = detail?.steps_version ?? null;
    if (!dirty) { setSteps(server); setBase({ steps: server, version }); setProblem(''); setClash(null); } else if (sameSteps(server, base.steps)) setBase({ steps: server, version });
  }

  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);
  useEffect(() => () => onDirty?.(false), [onDirty]);
  useEffect(() => { if (!editable || !recipe.id) return; if (changed) keepStepsDraft(recipe.id, cleanSteps(steps), base.version); else dropStepsDraft(recipe.id); }, [changed, steps, base.version, editable, recipe.id]);
  useEffect(() => {
    if (!dirty) return undefined;
    const stop = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', stop);
    return () => window.removeEventListener('beforeunload', stop);
  }, [dirty]);

  const missing = mediaPaths(steps).filter((p) => !urls[p]).join('|');
  useEffect(() => {
    if (!missing || !recipe.id) return undefined;
    let live = true;
    mediaLinks(supabase, { recipeId: recipe.id }).then((r) => { if (live && Object.keys(r.urls).length) setUrls((old) => ({ ...r.urls, ...old })); });
    return () => { live = false; };
  }, [missing, recipe.id]);

  const rows = stepRows(steps);
  const locked = !editable || saving || waits || !ready;
  const put = (next) => { setSteps(next); setProblem(''); };
  const addFile = async (id, file) => {
    const kind = /^video/.test(file.type) || /\.(mp4|mov|m4v|webm)$/i.test(file.name || '') ? 'video' : 'image';
    setBusy((b) => ({ ...b, [id]: kind })); setProblem('');
    const r = await uploadMedia(supabase, recipe.id, file, (p) => setParts((old) => ({ ...old, [id]: p })));
    setBusy((b) => { const next = { ...b }; delete next[id]; return next; });
    if (r.error) { setProblem(r.error); say(r.error, 'error'); return; }
    setUrls((u) => ({ ...u, [r.media.path]: r.preview }));
    setSteps((list) => changeAt(list, id, { media: r.media }));
  };

  const save = async () => {
    const words = stepsProblem(steps);
    if (words) { setProblem(words); return; }
    setSaving(true); setProblem(''); setClash(null); onSaving?.(true);
    const sent = cleanSteps(steps);
    const r = await stockApi.saveRecipeSteps(recipe.id, sent, base.version);
    if (r.error) {
      setSaving(false); onSaving?.(false);
      if (r.conflict) setClash({ by: r.conflict.by_name || 'Somebody', version: r.conflict.row_version });
      else setProblem(r.error.message || 'The steps did not save. Try again.');
      return;
    }
    const kept = stepsOf({ steps: r.data?.steps || sent });
    dropStepsDraft(recipe.id);
    setSteps(kept); setBase({ steps: kept, version: r.data?.row_version ?? base.version }); setRestored(false);
    say(kept.length ? `Steps saved: ${stepsSummary(kept)}.` : 'Saved with no steps.');
    try { await onSaved?.(); } finally { setSaving(false); onSaving?.(false); }
  };
  const loadTheirs = async () => {
    const r = await stockApi.recipeDetail(recipe.id);
    if (r.error) { say(r.error.message, 'error'); return; }
    const now = stepsOf(r.data?.recipe);
    setSteps(now); setBase({ steps: now, version: r.data?.steps_version ?? null }); setProblem(''); setClash(null); setRestored(false);
    onSaved?.();
  };

  // ── moving a step: the handle follows a finger, a pen or a mouse; the arrow keys do the same ──
  const move = (id, to) => {
    const next = moveTo(latest.current, id, to);
    if (next === latest.current) return;
    latest.current = next;
    put(next);
    setTold(`Moved to place ${next.findIndex((s) => s.id === id) + 1} of ${next.length}.`);
  };
  const grab = (e, id) => {
    if (locked || (e.pointerType === 'mouse' && e.button !== 0)) return;
    e.preventDefault();
    e.currentTarget.focus?.();
    setDrag(id);
    const finger = e.pointerId;   // a second finger or a palm moves nothing
    const onMove = (ev) => {
      if (ev.pointerId !== finger) return;
      const els = [...(rowsRef.current?.children || [])];
      const from = latest.current.findIndex((s) => s.id === id);
      // past the middle of a neighbour, the two change places
      let to = from;
      els.forEach((el, i) => {
        const b = el.getBoundingClientRect();
        const mid = b.top + b.height / 2;
        if (i < from && ev.clientY < mid) to = Math.min(to, i);
        if (i > from && ev.clientY > mid) to = Math.max(to, i);
      });
      if (to !== from) { move(id, to); requestAnimationFrame(() => rowsRef.current?.children?.[to]?.scrollIntoView?.({ block: 'nearest' })); }
    };
    const end = (ev) => { if (ev.pointerId !== finger) return; setDrag(null); window.removeEventListener('pointermove', onMove); window.removeEventListener('pointerup', end); window.removeEventListener('pointercancel', end); };
    window.addEventListener('pointermove', onMove); window.addEventListener('pointerup', end); window.addEventListener('pointercancel', end);
  };
  const onGripKey = (e, id, i) => {
    if (locked || !['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    move(id, i + (e.key === 'ArrowUp' ? -1 : 1));
    const grip = e.currentTarget;
    requestAnimationFrame(() => { grip.focus?.(); grip.scrollIntoView?.({ block: 'nearest' }); });
  };

  const onKey = (e, s) => {
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent?.isComposing) return;
    e.preventDefault();
    if (s.kind === 'heading') { const st = newStep(); put(addAfter(steps, steps.findIndex((x) => x.id === s.id), st)); setFocus(st.id); return; }
    const r = splitAt(steps, s.id, e.currentTarget.selectionStart);
    put(r.list); setFocus(r.focus);
  };
  const onPaste = (e, s) => {
    const r = pasteAt(steps, s.id, e.clipboardData?.getData('text') || '', e.currentTarget.selectionStart, e.currentTarget.selectionEnd);
    if (r) { e.preventDefault(); put(r.list); setFocus(r.focus); }
  };
  const addAtEnd = (kind) => { const s = newStep('', kind); put([...steps, s]); setFocus(s.id); };

  return (
    <div className="steps-wrap">
      <style>{CSS}</style>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap', marginBottom: 14 }}>
        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          <div style={ui.sub}>{editable ? 'What the kitchen does, one step at a time. They open it from the Prep list and from the recipe card.' : 'What the kitchen does, one step at a time.'}</div>
        </div>
        {siteId && steps.length > 0 && <Btn kind="soft" onClick={() => setLook(true)}>See it as the kitchen does</Btn>}
      </div>

      {!ready && <div style={{ marginBottom: 12 }}><Notice tone="warn">Steps need a database update first. Until then the method is on the recipe as plain text.</Notice></div>}
      {restored && changed && <div style={{ marginBottom: 12 }}><Notice tone="info">These are the changes you made before. They are not saved yet.</Notice></div>}
      {ready && waits && editable && <div style={{ marginBottom: 12 }}><Notice tone="warn">Save the recipe above first, then change the steps.</Notice></div>}

      {!editable || !ready ? (
        <div style={ui.card}>{steps.length ? <RecipeStepsList steps={steps} size={17} gap={12} /> : <EmptyLine>No steps yet.</EmptyLine>}</div>
      ) : (
        <>
          {steps.length === 0 && (
            <div style={{ ...ui.card, textAlign: 'center', padding: 32 }}>
              <div style={{ fontSize: 20, fontWeight: 700 }}>No steps yet</div>
              <div style={{ ...ui.sub, margin: '6px auto 18px', maxWidth: 520 }}>Add the first one. If the method is already in a document, copy it and paste it into the first step: each line becomes a step.</div>
              <Btn kind="primary" disabled={locked} onClick={() => addAtEnd('step')}>Add the first step</Btn>
            </div>
          )}
          <ol className="steps-list" ref={rowsRef}>
            {rows.map((s, i) => {
              const what = s.kind === 'heading' ? `heading ${s.text || ''}`.trim() : `step ${s.n}`;
              return (
                <li key={s.id} className={`step-row${s.kind === 'heading' ? ' head' : ''}${drag === s.id ? ' lift' : ''}${over === s.id ? ' over' : ''}`}
                  onDragOver={(e) => { if (s.kind !== 'heading' && !locked && [...(e.dataTransfer?.types || [])].includes('Files')) { e.preventDefault(); setOver(s.id); } }}
                  onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null); }}
                  onDrop={(e) => { const f = e.dataTransfer?.files?.[0]; setOver(null); if (f && s.kind !== 'heading' && !locked) { e.preventDefault(); addFile(s.id, f); } }}>
                  <button type="button" className="step-icon step-grip" disabled={locked} aria-label={`Move ${what}. Use the up and down arrow keys`} title="Drag to move"
                    onPointerDown={(e) => grab(e, s.id)} onKeyDown={(e) => onGripKey(e, s.id, i)}><Icon name="grip" size={22} /></button>
                  {s.kind !== 'heading' && <div className="step-n">{s.n}</div>}
                  <div className="step-words">
                    <Words heading={s.kind === 'heading'} value={s.text} readOnly={locked} focusMe={focus === s.id} onFocused={() => setFocus(null)} aria-label={`Step ${s.n}`} placeholder={s.n === 1 ? 'Dice the onions small' : 'What happens next'}
                      onChange={(v) => { if (!locked) put(changeAt(steps, s.id, { text: v })); }} onKeyDown={(e) => { if (!locked) onKey(e, s); }} onPaste={(e) => { if (!locked) onPaste(e, s); }} />
                  </div>
                  {s.kind !== 'heading' && (
                    <div className="step-media">
                      <Picture step={s} n={s.n} url={s.media ? urls[s.media.path] : ''} busy={busy[s.id]} part={parts[s.id]} locked={locked} onFile={(f) => { if (!locked) addFile(s.id, f); }} onRemove={() => { if (!locked) put(changeAt(steps, s.id, { media: undefined })); }} />
                    </div>
                  )}
                  <div className="step-tools">
                    <button type="button" className="step-icon" disabled={locked || !!busy[s.id]} aria-label={`Copy ${what}`} title="Copy" onClick={() => put(copyAt(steps, s.id))}><Icon name="copy" size={20} /></button>
                    <button type="button" className="step-icon" disabled={locked || !!busy[s.id]} aria-label={`Delete ${what}`} title="Delete" onClick={() => put(removeAt(steps, s.id))}><Icon name="trash" size={20} /></button>
                  </div>
                </li>
              );
            })}
          </ol>
          {steps.length > 0 && (
            <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 14 }}>
              <Btn kind="soft" disabled={locked} onClick={() => addAtEnd('step')}>+ Add a step</Btn>
              <Btn disabled={locked} onClick={() => addAtEnd('heading')}>+ Add a heading</Btn>
            </div>
          )}
          <div aria-live="polite" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clipPath: 'inset(50%)' }}>{told}</div>

          {problem && <div style={{ marginTop: 14 }} role="alert"><Notice tone="bad">{problem}</Notice></div>}
          {clash && (
            <div style={{ marginTop: 14 }} role="alert">
              <Notice tone="bad" actions={[{ label: 'Load theirs', onClick: loadTheirs }, { label: 'Keep mine', onClick: () => { setBase((b) => ({ steps: b.steps, version: clash.version })); setClash(null); say('Press Save steps to save yours.'); } }]}>
                {clash.by} changed this recipe while you were working, so your steps are not saved yet. Press Load theirs to see the recipe as it is now, or Keep mine to save your steps over it.
              </Notice>
            </div>
          )}
          {(dirty || saving) && (
            <div className="step-save">
              <span style={{ fontSize: 17 }}>{uploading ? 'Adding a photo or video' : <><b>Not saved yet.</b> <span style={{ color: 'var(--t2)' }}>{stepsSummary(cleanSteps(steps))}</span></>}</span>
              <span style={{ display: 'flex', gap: 10 }}>
                <Btn disabled={saving || uploading} onClick={() => { put(base.steps); setRestored(false); }}>Undo changes</Btn>
                <Btn kind="primary" disabled={locked || uploading || !!clash} onClick={save}>{saving ? 'Saving' : 'Save steps'}</Btn>
              </span>
            </div>
          )}
        </>
      )}

      {look && <FollowRecipe client={supabase} locationId={siteId} recipeId={recipe.id} title={recipe.name} making="One batch, as the kitchen sees it" steps={cleanSteps(steps)} urls={urls} onClose={() => setLook(false)} />}
    </div>
  );
}
