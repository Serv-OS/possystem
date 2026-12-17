/**
 * Which printer? (5.12.318, Peter 16 Dec 2026): pressing Print label asks which printer, and offers the
 * printers set up at that site in Hardware, Printers. One printer at the site: nothing to choose, so it
 * goes straight to it. The printer used last on this device at this site is first.
 *
 *   const { pick, picker } = useLabelPrinter({ siteId, client });
 *   const choice = await pick();            // { printer } | { error } | null (Cancel)
 *   ... {picker} drawn once anywhere on the screen
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './ServOSIcons';
import { getActiveLocationSync } from '../lib/supabase';
import { labelPrintersAt, lastLabelPrinterId, printerLine, rememberLabelPrinter } from '../lib/labelPrint';
import { NO_LABEL_PRINTER } from '../lib/stock/batchLabel';

const row = { display: 'flex', alignItems: 'center', gap: 14, width: '100%', minHeight: 64, padding: '10px 16px', borderRadius: 14, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t1)', fontFamily: 'inherit', fontSize: 18, fontWeight: 700, textAlign: 'left', cursor: 'pointer' };

/** This device's own list, only when it belongs to the site asked for. */
function cachedFor(siteId) {
  try { return String(getActiveLocationSync() || '') === String(siteId) ? JSON.parse(localStorage.getItem('rpos-printers') || '[]') : null; } catch { return null; }
}

// the kitchen screen is always dark, whatever the theme of the device
const DARK = { '--bg': '#0C0E0D', '--bg1': '#161A18', '--bg2': '#1b201d', '--t1': '#FFFFFF', '--t2': '#AEB8B3', '--t3': '#AEB8B3', '--bdr': 'rgba(255,255,255,.12)', '--bdr2': 'rgba(255,255,255,.2)', colorScheme: 'dark' };

function Sheet({ printers, lastId, onPick, onClose, dark }) {
  const first = useRef(null);
  useEffect(() => {
    const t = setTimeout(() => first.current?.focus(), 30);
    const key = (e) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', key, true);
    return () => { clearTimeout(t); window.removeEventListener('keydown', key, true); };
  }, [onClose]);
  return createPortal(
    <div onClick={onClose} style={{ ...(dark ? DARK : {}), position: 'fixed', inset: 0, zIndex: 100000, background: 'rgba(0,0,0,.5)', display: 'grid', placeItems: 'center', padding: 16 }}>
      <div role="dialog" aria-modal="true" aria-label="Which printer?" onClick={(e) => e.stopPropagation()} style={{ width: 'min(460px, 100%)', maxHeight: '86vh', overflowY: 'auto', background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 20, padding: 22, boxSizing: 'border-box' }}>
        <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--t1)', marginBottom: 14 }}>Which printer?</div>
        <div style={{ display: 'grid', gap: 10 }}>
          {printers.map((p, i) => (
            <button key={p.id} type="button" ref={i === 0 ? first : null} onClick={() => onPick(p)} style={row}>
              <Icon name="printer" size={24} />
              <span style={{ minWidth: 0 }}>
                <span style={{ display: 'block', overflowWrap: 'anywhere' }}>{p.name}</span>
                {printerLine(p, lastId) && <span style={{ display: 'block', fontSize: 15, fontWeight: 500, color: 'var(--t3)', marginTop: 2 }}>{printerLine(p, lastId)}</span>}
              </span>
            </button>
          ))}
        </div>
        <button type="button" onClick={onClose} style={{ ...row, justifyContent: 'center', minHeight: 52, marginTop: 14, background: 'transparent', fontSize: 17, color: 'var(--t2)' }}>Cancel</button>
      </div>
    </div>, document.body);
}

export function useLabelPrinter({ siteId, client, dark = false }) {
  const [ask, setAsk] = useState(null);   // { printers, done }
  const waiting = useRef(null);
  // a screen closed while it is asking: the answer is Cancel, never a label to nowhere
  useEffect(() => () => { waiting.current?.(null); waiting.current = null; }, []);

  const pick = useCallback(async () => {
    const { printers, error } = await labelPrintersAt(siteId, { client, cached: cachedFor(siteId) });
    if (error) return { error: `The printers at this site could not be read. ${error}` };
    if (!printers.length) return { error: NO_LABEL_PRINTER };
    if (printers.length === 1) return { printer: printers[0] };
    return new Promise((resolve) => {
      waiting.current = resolve;
      setAsk({ printers });
    });
  }, [siteId, client]);

  const answer = useCallback((p) => {
    if (p) rememberLabelPrinter(siteId, p.id);
    setAsk(null);
    const done = waiting.current; waiting.current = null;
    done?.(p ? { printer: p } : null);
  }, [siteId]);
  const cancel = useCallback(() => answer(null), [answer]);

  return { pick, picker: ask ? <Sheet printers={ask.printers} lastId={lastLabelPrinterId(siteId)} onPick={answer} onClose={cancel} dark={dark} /> : null };
}
