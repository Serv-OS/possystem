// src/lib/useScanBurst.js (5.12.321)
//
// Hear a hand scanner while a box is open. A scanner "types" what it reads, fast, then stops. This
// gathers those keys and hands over the whole text once they stop (`gapMs` with no key).
//
//   takeInInputs false (the gift boxes): a box with the cursor gets its keys as normal; this only
//     hears a scan when nothing has the cursor (staff tapped the screen, so the box lost it).
//   takeInInputs true (the ID check): every key is this one's while it is open, and the cursor is
//     taken off any box first. On an Android POS a box with the cursor can make the keyboard app
//     swallow the scanner's keys before the page ever sees them.
//
// Keys are taken in the capture phase, so the app wide staff card and customer code reader
// (useCardScan) never sees a gift card or an ID as a staff card. Enter on its own (nothing gathered)
// is left alone, so a focused button still works.
import { useEffect, useRef } from 'react';
import { scanKeyChar } from './scanText.js';

const editable = (t) => !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);

export function useScanBurst(onScan, { active = true, takeInInputs = false, gapMs = 200, minLen = 6 } = {}) {
  const cb = useRef(onScan);
  useEffect(() => { cb.current = onScan; });
  useEffect(() => {
    if (!active || typeof window === 'undefined') return undefined;
    if (takeInInputs && editable(document.activeElement)) { try { document.activeElement.blur(); } catch { /* ignore */ } }
    let buf = '';
    let timer = null;
    const flush = () => {
      const text = buf; buf = ''; timer = null;
      if (text.trim().length >= minLen && typeof cb.current === 'function') cb.current(text);
    };
    const onKey = (e) => {
      if (!takeInInputs && editable(e.target)) return;
      const ch = scanKeyChar(e);
      if (ch == null) return;
      if (!buf && (ch === '\n' || ch === ' ')) return;   // a lone Enter or Space belongs to the screen
      buf += ch;
      e.preventDefault(); e.stopPropagation();
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, gapMs);
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); if (timer) clearTimeout(timer); };
  }, [active, takeInInputs, gapMs, minLen]);
}
