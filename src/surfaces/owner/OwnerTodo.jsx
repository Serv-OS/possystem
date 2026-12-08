// src/surfaces/owner/OwnerTodo.jsx
//
// 5.12.232: the AI on the Owner app, out of the way of the sales. Peter, 8 Dec 2026: the AI cards
// were in the middle of the home screen; "this should be things to action so it doesnt hinder
// looking at sales". So the home screen is sales only, and one button floats at the bottom:
//   * "3 things need you" with the first one named, when the AI has something to answer,
//   * "Morning brief is ready" when there is a brief this phone has not opened,
//   * a small "All done" otherwise (still opens the sheet: brief, answered items, AI impact).
// Tapping it opens a sheet from the bottom: items to answer first (Yes or No), then the morning
// brief, then AI impact. The AI suggests; nothing runs until the owner says Yes.
// Icons, never emoji; UK English; no em or en dashes in anything shown.

import { useEffect, useRef, useState } from 'react';
import AiActionItems, { useActionItems } from '../shared/AiActionItems';
import AiImpactCard from '../shared/AiImpactCard';
import AiAlertsControl from '../shared/AiAlertsControl';
import { Icon } from '../../components/ServOSIcons';
import { splitItems } from '../../lib/aiActions';
import { todoPill, readSeen, markSeen } from '../../lib/ownerTodo';

const store = () => { try { return window.localStorage; } catch { return null; } };
const REFRESH_MS = 120000;

const CSS = `
@keyframes svTodoUp{from{transform:translateY(100%)}to{transform:none}}
@keyframes svTodoFade{from{opacity:0}to{opacity:1}}
@keyframes svTodoIn{from{transform:translateY(16px);opacity:0}to{transform:none;opacity:1}}
.sv-todo-pill{transition:transform .15s ease}
.sv-todo-pill:active{transform:scale(.97)}
@media (prefers-reduced-motion:reduce){.sv-todo-sheet,.sv-todo-back,.sv-todo-pill{animation:none!important;transition:none!important}}
`;

export default function OwnerTodo({ showVenue = false, hidden = false }) {
  const s = useActionItems();
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(() => readSeen(store()));
  const sheetRef = useRef(null);

  // Keep the count fresh while the app is open, and when the owner comes back to it.
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') s.load(); }, REFRESH_MS);
    const onVis = () => { if (document.visibilityState === 'visible') s.load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis); };
  }, [s.load]);

  // The sheet: Escape closes it, the page behind does not scroll.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    sheetRef.current?.focus();
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [open]);

  if (s.needsUpdate || (s.loading && !s.items.length && !s.briefs.length)) return null;

  const { waiting } = splitItems(s.items);
  const pill = todoPill({ waiting: showVenue ? waiting : waiting.map((w) => ({ ...w, venue: '' })), briefs: s.briefs, seen });
  const small = pill.kind === 'clear';

  const show = () => {
    setOpen(true);
    s.load();
    if (s.briefs.length) setSeen((v) => markSeen(store(), v, s.briefs));
  };

  return (
    <>
      <style>{CSS}</style>
      {/* Room at the end of the page so the button never covers the last venue. */}
      <div aria-hidden style={{ height: 64 }} />

      {!hidden && !open && (
        <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 40, pointerEvents: 'none',
          display: 'flex', justifyContent: small ? 'flex-end' : 'center',
          padding: '0 14px calc(14px + env(safe-area-inset-bottom, 0px))' }}>
          <div style={{ width: '100%', maxWidth: 492, display: 'flex', justifyContent: small ? 'flex-end' : 'center' }}>
            <button type="button" onClick={show} className="sv-glass sv-todo-pill"
              aria-label={pill.kind === 'todo' ? `${pill.title}. Open the to do list` : `${pill.title}. Open the AI`}
              style={{ pointerEvents: 'auto', fontFamily: 'inherit', cursor: 'pointer', color: 'var(--t1)', backgroundColor: 'var(--bg1, #161A18)',
                display: 'flex', alignItems: 'center', gap: 10, minHeight: small ? 44 : 56,
                width: small ? 'auto' : '100%', padding: small ? '0 14px' : '8px 10px 8px 8px',
                borderRadius: 999, border: `1px solid ${pill.kind === 'todo' ? 'var(--acc-b)' : 'var(--bdr)'}`,
                boxShadow: '0 8px 28px rgba(0,0,0,.28)', animation: 'svTodoIn .35s cubic-bezier(.2,.8,.2,1)' }}>
              {small ? (
                <>
                  <Icon name="checkSquare" size={16} style={{ color: 'var(--grn)' }} />
                  <span style={{ fontSize: 13, fontWeight: 800 }}>All done</span>
                </>
              ) : (
                <>
                  <span style={{ width: 40, height: 40, borderRadius: 999, flexShrink: 0, display: 'grid', placeItems: 'center',
                    background: pill.kind === 'todo' ? 'var(--acc)' : 'var(--acc-d)', color: pill.kind === 'todo' ? 'var(--on-acc, #fff)' : 'var(--acc)',
                    fontWeight: 900, fontSize: 16 }}>
                    {pill.kind === 'todo' ? pill.count : <Icon name="sunrise" size={18} />}
                  </span>
                  <span style={{ flex: 1, minWidth: 0, textAlign: 'left' }}>
                    <span style={{ display: 'block', fontSize: 14.5, fontWeight: 800, lineHeight: 1.2 }}>{pill.title}</span>
                    {pill.sub && <span style={{ display: 'block', fontSize: 12, color: 'var(--t3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{pill.sub}</span>}
                  </span>
                  <span style={{ fontSize: 20, color: 'var(--t3)', padding: '0 6px', flexShrink: 0 }} aria-hidden>›</span>
                </>
              )}
            </button>
          </div>
        </div>
      )}

      {open && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 60, display: 'flex', alignItems: 'flex-end', justifyContent: 'center' }}>
          <div className="sv-todo-back" onClick={() => setOpen(false)} aria-hidden
            style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,.5)', animation: 'svTodoFade .2s ease' }} />
          <div ref={sheetRef} tabIndex={-1} role="dialog" aria-modal="true" aria-label="To do" className="sv-todo-sheet"
            style={{ position: 'relative', width: '100%', maxWidth: 520, maxHeight: '88vh', overflowY: 'auto', outline: 'none',
              background: 'var(--bg, #0F1211)', color: 'var(--t1)', borderRadius: '22px 22px 0 0', borderTop: '1px solid var(--bdr)',
              padding: '8px 14px calc(20px + env(safe-area-inset-bottom, 0px))', animation: 'svTodoUp .28s cubic-bezier(.2,.8,.2,1)' }}>
            <div aria-hidden style={{ width: 40, height: 5, borderRadius: 3, background: 'var(--bdr2, var(--bdr))', margin: '2px auto 10px' }} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, position: 'sticky', top: -8, zIndex: 1, background: 'var(--bg, #0F1211)', padding: '4px 0 6px' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 20, fontWeight: 900, letterSpacing: '-.01em' }}>{waiting.length ? `To do (${waiting.length})` : 'To do'}</div>
                <div style={{ fontSize: 12, color: 'var(--t3)' }}>Nothing happens unless you say Yes.</div>
              </div>
              <button type="button" onClick={() => setOpen(false)} aria-label="Close"
                style={{ width: 44, height: 44, borderRadius: 999, border: '1px solid var(--bdr)', background: 'transparent', color: 'var(--t1)', cursor: 'pointer', display: 'grid', placeItems: 'center', flexShrink: 0 }}>
                <Icon name="close" size={18} />
              </button>
            </div>
            <AiActionItems source={s} showVenue={showVenue} briefLast hideHead />
            {/* 5.12.234: alerts on this phone (the Owner iOS app needs its next build; a browser works now) */}
            <div style={{ margin: '14px 0 0', padding: 16, borderRadius: 18, border: '1px solid var(--bdr)', background: 'var(--bg1, #161A18)' }}>
              <AiAlertsControl ownerApp />
            </div>
            <div style={{ height: 12 }} />
            <AiImpactCard />
          </div>
        </div>
      )}
    </>
  );
}
