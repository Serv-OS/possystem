// src/components/FollowRecipe.jsx
//
// Step by step recipes (5.12.317): the kitchen follows a recipe one step at a time, full screen, on a
// tablet, a phone or a kitchen screen. Opened from a line of the Prep list (Back Office and the Manager
// app), from a recipe card, and from the Steps page to see what the kitchen will see.
//
//   The amounts first, for what is being made (2 batches: twice every line), then one page a step:
//   its section, its words in big type, its photo or video, and a wide Back and Next.
//   All steps lists them, to jump straight to one. The screen stays awake while it is open.
//
// It reads stock_recipe_card with the client it is given (a login, or a paired device at its own site), and
// the photos through the recipe-media function. Nothing is written. times is how many times the recipe is
// being made; make ({ qty, unit }) works it out from what the card says the recipe makes; null means it cannot
// be worked out, and the screen says the amounts are for one recipe. An ingredient made here opens its own
// steps on top, at the amount this recipe takes; Close comes back. `steps` shows steps that are not saved
// yet (the editor's preview); `urls` are links the caller already has.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { readRecipeCard } from '../lib/recipeCard';
import { amountsFor, amountWords, followPages, mediaPaths, saysAmount, stepRows, stepsOf, timesFor } from '../lib/recipeSteps';
import { mediaLinks } from '../lib/recipeMedia';
import { Icon } from './ServOSIcons';

// the kitchen screen is always dark, whatever the theme of the device
const DARK = { '--bg': '#0C0E0D', '--bg1': '#161A18', '--bg2': '#1b201d', '--bg3': '#232826', '--t1': '#FFFFFF', '--t2': '#AEB8B3', '--bdr': 'rgba(255,255,255,.12)', '--bdr2': 'rgba(255,255,255,.2)', '--acc': '#22C55E', '--acc-d': 'rgba(34,197,94,.15)', colorScheme: 'dark' };

const CSS = `
.follow{position:fixed;inset:0;z-index:100000;display:flex;flex-direction:column;background:var(--bg);color:var(--t1);font-size:17px;line-height:1.5}
.follow:focus{outline:0}
.follow button{font-family:inherit;cursor:pointer}
.follow button:focus-visible,.follow video:focus-visible{outline:3px solid var(--acc);outline-offset:2px}
.follow-head{display:flex;gap:16px;align-items:center;padding:max(14px,env(safe-area-inset-top)) 20px 12px}
.follow-title{flex:1;min-width:0}
.follow-title h2{margin:0;font-size:22px;font-weight:700;line-height:1.2;overflow-wrap:anywhere}
.follow-title p{margin:2px 0 0;font-size:17px;color:var(--t2)}
.follow-quiet{min-height:48px;padding:0 18px;border-radius:12px;border:1px solid var(--bdr2);background:transparent;color:var(--t1);font-size:17px;font-weight:600;white-space:nowrap}
.follow-bar{height:6px;margin:0 20px;border-radius:3px;background:var(--bg3);overflow:hidden;flex:none}
.follow-bar>i{display:block;height:100%;border-radius:3px;background:var(--acc);transition:width .2s ease}
.follow-body{flex:1;min-height:0;overflow:auto;padding:24px 20px}
.follow-page{min-height:100%;display:grid;gap:24px;align-content:center;max-width:1400px;margin:0 auto}
.follow-page.words{max-width:1080px}
.follow-where{font-size:20px;font-weight:700;color:var(--acc);margin:0 0 10px}
.follow-words{margin:0;font-size:clamp(26px,3.6vw,46px);font-weight:600;line-height:1.3;white-space:pre-wrap;overflow-wrap:anywhere;text-wrap:pretty}
.follow-words.long{font-size:clamp(21px,2.4vw,32px);font-weight:500;line-height:1.45}
.follow-note{margin:18px 0 0;padding:12px 16px;border-radius:12px;background:color-mix(in srgb,#F5A623 16%,transparent);font-size:17px}
.follow-media{border-radius:20px;overflow:hidden;background:var(--bg2);display:grid;place-items:center;min-height:200px}
.follow-media img,.follow-media video{display:block;width:100%;max-height:46vh;object-fit:contain}
.follow-media p{margin:0;padding:24px;color:var(--t2);text-align:center}
.follow-foot{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr);gap:12px;align-items:center;padding:12px 20px max(16px,env(safe-area-inset-bottom));border-top:1px solid var(--bdr)}
.follow-foot span{font-size:17px;color:var(--t2);text-align:center;white-space:nowrap;font-variant-numeric:tabular-nums}
.follow-go{min-height:64px;border-radius:16px;font-size:21px;font-weight:700;border:1px solid var(--bdr2);background:transparent;color:var(--t1)}
.follow-go.main{background:var(--acc);border-color:var(--acc);color:#06210F}
.follow-go:disabled{opacity:.35;cursor:default}
.follow-need{width:100%;max-width:760px;margin:0 auto;padding:0;list-style:none}
.follow-need li{display:grid;grid-template-columns:minmax(110px,auto) 1fr auto;gap:20px;align-items:baseline;padding:14px 0;border-bottom:1px solid var(--bdr);font-size:clamp(20px,2.2vw,26px)}
.follow-need li:last-child{border-bottom:0}
.follow-need b{font-variant-numeric:tabular-nums;white-space:nowrap}
.follow-need small{display:block;font-size:17px;color:var(--t2);font-weight:400}
.follow-all{width:100%;max-width:860px;margin:0 auto;display:grid;gap:8px}
.follow-all h3{margin:18px 0 2px;font-size:20px;font-weight:700;color:var(--acc)}
.follow-all button{display:grid;grid-template-columns:36px 1fr auto;gap:12px;align-items:center;width:100%;min-height:60px;padding:12px 16px;border-radius:14px;border:1px solid var(--bdr);background:var(--bg1);color:var(--t1);font-size:19px;text-align:left}
.follow-all button[aria-current=step]{border-color:var(--acc);background:var(--acc-d)}
.follow-all button span:nth-child(2){overflow-wrap:anywhere;white-space:pre-wrap}
@media (min-width:820px) and (orientation:landscape){
  .follow-page.two{grid-template-columns:minmax(0,1fr) minmax(0,1.1fr);gap:40px;align-items:center}
  .follow-page.two .follow-media img,.follow-page.two .follow-media video{max-height:64vh}
  .follow-page.two .follow-words{font-size:clamp(24px,2.6vw,38px)}
  .follow-page.two .follow-words.long{font-size:clamp(20px,1.9vw,28px)}
}
@media (max-width:560px){
  .follow-head{flex-wrap:wrap;gap:10px;padding-left:16px;padding-right:16px}
  .follow-title{flex:1 1 100%;order:2}
  .follow-head .follow-quiet:last-child{margin-left:auto}
  .follow-foot{grid-template-columns:1fr 1.6fr;padding-left:16px;padding-right:16px}
  .follow-foot span{grid-column:1/-1;grid-row:1}
  .follow-body{padding:18px 16px}
}
@media (prefers-reduced-motion:reduce){.follow-bar>i{transition:none}}
`;

/** Keep the screen awake while the recipe is open: nobody unlocks a tablet with dough on their hands. */
function useAwake() {
  useEffect(() => {
    let lock = null; let live = true;
    const ask = () => {
      try {
        if (document.visibilityState === 'visible') navigator.wakeLock?.request('screen').then((l) => { if (live) lock = l; else l.release().catch(() => {}); }).catch(() => {});
      } catch { /* a browser without it just dims as before */ }
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => { live = false; document.removeEventListener('visibilitychange', ask); lock?.release?.().catch(() => {}); };
  }, []);
}

function Media({ media, url, words, waiting, onBroken, onAgain }) {
  if (!url) return waiting ? <p>Loading the picture</p> : <div style={{ textAlign: 'center', padding: 20 }}><p>The picture did not load. The words are all here.</p><button type="button" className="follow-quiet" onClick={onAgain}>Try again</button></div>;
  if (media.type === 'video') {
    const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion:reduce)').matches;
    return <video key={url} src={url} controls playsInline muted loop autoPlay={!still} preload="auto" onError={onBroken} aria-label={words || 'Video of this step'} />;
  }
  return <img key={url} src={url} alt={words ? `How it looks: ${words.slice(0, 120)}` : 'How this step looks'} onError={onBroken} />;
}

export default function FollowRecipe({ client, locationId, recipeId = null, menuItemId = null, title = '', making = '', times = 1, make = null, steps = null, urls = null, dark = false, onClose }) {
  const [got, setGot] = useState({ loading: true, card: null, error: '' });
  const [links, setLinks] = useState({ urls: urls || {}, done: false });
  const [page, setPage] = useState(0);      // 0 is the amounts, then one a step
  const [all, setAll] = useState(false);
  const [tries, setTries] = useState(0);
  const asked = useRef(0);                  // how many times a broken picture asked for new links
  const box = useRef(null);
  const body = useRef(null);
  useAwake();

  useEffect(() => {
    let live = true;
    readRecipeCard(client, locationId, { menuItemId, recipeId }).then(({ card, error }) => {
      if (live) setGot({ loading: false, card: card?.recipe_id ? card : null, error: error ? (error.message || 'The recipe did not open.') : '' });
    });
    return () => { live = false; };
  }, [client, locationId, menuItemId, recipeId, tries]);

  const list = useMemo(() => steps || stepsOf(got.card), [steps, got.card]);
  const pages = useMemo(() => followPages(list), [list]);
  const count = make ? timesFor(make, got.card) : times;      // null: it cannot be worked out
  const need = useMemo(() => amountsFor(got.card?.build, count ?? 1), [got.card, count]);
  const many = count == null || Math.abs(count - 1) > 0.0001;
  const oneMakes = got.card?.yield_qty != null ? amountWords(got.card.yield_qty, got.card.yield_unit) : '';
  const doing = making || (make ? amountWords(make.qty, make.unit) : '');
  const [inner, setInner] = useState(null);                   // an ingredient made here, opened on top
  const paths = useMemo(() => mediaPaths(list).filter((p) => !(urls || {})[p]), [list, urls]);
  const wants = paths.join('|');

  const askLinks = useCallback(async () => {
    const r = await mediaLinks(client, { locationId, menuItemId, recipeId });
    setLinks((old) => ({ urls: { ...old.urls, ...r.urls }, done: true }));
    // every photo is fetched now, so a drop in the WiFi half way through a recipe loses nothing
    for (const [p, u] of Object.entries(r.urls)) if (!/\.(mp4|mov|webm)$/.test(p)) { const i = new Image(); i.src = u; }
  }, [client, locationId, menuItemId, recipeId]);
  useEffect(() => { if (wants) Promise.resolve().then(askLinks); }, [wants, askLinks]);
  const broken = () => { if (asked.current < 2) { asked.current += 1; askLinks(); } };

  const last = pages.length;
  const at = Math.min(page, last);
  const cur = at > 0 ? pages[at - 1] : null;
  const go = useCallback((n) => { setAll(false); setPage(Math.max(0, Math.min(last, n))); body.current?.scrollTo?.(0, 0); }, [last]);

  useEffect(() => {
    const was = document.activeElement;
    box.current?.focus?.();
    return () => { try { was?.focus?.(); } catch { /* the button may be gone */ } };
  }, []);
  const key = (e) => {
    e.stopPropagation();   // a recipe opened on top of this one, or the page under it, never hears these keys
    if (e.key === 'Escape') { e.nativeEvent?.stopImmediatePropagation?.(); onClose?.(); return; }
    if (e.target.tagName === 'VIDEO') return;
    if (e.key === 'ArrowRight') go(at + 1);
    if (e.key === 'ArrowLeft') go(at - 1);
    if (e.key === 'Tab') {   // the keyboard stays inside the recipe
      const f = [...box.current.querySelectorAll('button:not(:disabled),video')];
      const first = f[0]; const end = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) { e.preventDefault(); end?.focus(); }
      else if (!e.shiftKey && document.activeElement === end) { e.preventDefault(); first?.focus(); }
    }
  };

  const linkOf = (m) => (urls || {})[m.path] || links.urls[m.path] || '';
  const name = title || got.card?.name || 'Recipe';
  const words = got.loading ? 'Opening the recipe'
    : got.error ? 'The recipe did not open. Check the connection and try again.'
      : !got.card && !steps ? 'This recipe is not on at this site.' : '';

  return createPortal(
    <div className="follow" role="dialog" aria-modal="true" aria-label={`${name}, step by step`} tabIndex={-1} ref={box} onKeyDown={key} onClick={(e) => e.stopPropagation()} style={dark ? DARK : undefined}>
      <style>{CSS}</style>
      <div className="follow-head">
        <div className="follow-title"><h2>{name}</h2>{doing && <p>{doing}</p>}</div>
        {!words && last > 0 && <button type="button" className="follow-quiet" aria-pressed={all} onClick={() => setAll(!all)}>{all ? 'One at a time' : 'All steps'}</button>}
        <button type="button" className="follow-quiet" onClick={onClose}>Close</button>
      </div>
      {!words && last > 0 && <div className="follow-bar" aria-hidden="true"><i style={{ width: `${(at / last) * 100}%` }} /></div>}

      <div className="follow-body" ref={body}>
        {words && (
          <div className="follow-page"><div style={{ textAlign: 'center' }} role="status">
            <p className="follow-words long">{words}</p>
            {got.error && <button type="button" className="follow-quiet" style={{ marginTop: 20 }} onClick={() => { setGot({ loading: true, card: null, error: '' }); setTries(tries + 1); }}>Try again</button>}
          </div></div>
        )}

        {!words && all && (
          <div className="follow-all">
            <button type="button" aria-current={at === 0 ? 'step' : undefined} onClick={() => go(0)}><Icon name="scale" size={22} /><span>What you need</span><span /></button>
            {stepRows(list).map((r) => (r.kind === 'heading' ? <h3 key={r.id}>{r.text}</h3> : (
              <button key={r.id} type="button" aria-current={cur?.id === r.id ? 'step' : undefined} onClick={() => go(r.n)}>
                <b>{r.n}</b><span>{r.text || 'See the picture'}</span>{r.media ? <Icon name={r.media.type === 'video' ? 'play' : 'image'} size={22} style={{ color: 'var(--t2)' }} /> : <span />}
              </button>
            )))}
          </div>
        )}

        {!words && !all && at === 0 && (
          <div className="follow-page">
            <div style={{ maxWidth: 760, width: '100%', margin: '0 auto' }}>
              <p className="follow-where">What you need</p>
              {count == null && <p style={{ margin: '0 0 8px', color: 'var(--t2)' }}>These are the amounts for one recipe{oneMakes ? `, which makes ${oneMakes}` : '. Set what it makes on the recipe, and they follow what you are making'}.</p>}
              {need.length === 0 ? <p className="follow-words long">No ingredients on this recipe yet.</p> : (
                <ul className="follow-need">
                  {need.map((n, i) => <li key={`${n.name}|${i}`}><b>{n.words}</b><span>{n.name}{n.after && <small>{n.after} once trimmed</small>}</span>{n.made && <button type="button" className="follow-quiet" aria-label={`${n.name}: the steps`} onClick={() => setInner({ ...n.made, title: n.name, making: n.words })}>Steps</button>}</li>)}
                </ul>
              )}
              {last === 0 && <p style={{ color: 'var(--t2)', marginTop: 20 }}>{got.card?.restricted ? 'The steps are kept by the kitchen that makes this.' : 'No steps are written for this recipe yet. Add them on the recipe, under Steps.'}</p>}
            </div>
          </div>
        )}

        {!words && !all && cur && (
          <div className={`follow-page${cur.media ? (cur.text ? ' two' : '') : ' words'}`}>
            <div aria-live="polite">
              {cur.heading && <p className="follow-where">{cur.heading}</p>}
              {cur.text && <p className={`follow-words${cur.text.length > 160 ? ' long' : ''}`}>{cur.text}</p>}
              {many && saysAmount(cur.text) && <p className="follow-note">Any amount in these words is for one recipe{oneMakes ? ` (${oneMakes})` : ''}.{doing ? ` You are making ${doing}.` : ''} The list at the start has the right amounts.</p>}
            </div>
            {cur.media && <div className="follow-media"><Media media={cur.media} url={linkOf(cur.media)} words={cur.text} waiting={!links.done} onBroken={broken} onAgain={() => { setLinks((l) => ({ ...l, done: false })); askLinks(); }} /></div>}
          </div>
        )}
      </div>

      {!words && last > 0 && (
        <div className="follow-foot">
          <button type="button" className="follow-go" disabled={at === 0} onClick={() => go(at - 1)}>Back</button>
          <span>{at === 0 ? `${last} step${last === 1 ? '' : 's'}` : `Step ${at} of ${last}`}</span>
          <button type="button" className="follow-go main" onClick={() => (at === last ? onClose?.() : go(at + 1))}>{at === 0 ? 'Start' : at === last ? 'Finish' : 'Next'}</button>
        </div>
      )}
      {inner && <FollowRecipe client={client} locationId={locationId} recipeId={inner.recipeId} title={inner.title} making={inner.making} times={inner.times} dark={dark} onClose={() => setInner(null)} />}
    </div>,
    document.body,
  );
}
