// src/components/DeliveryPauseControl.jsx
//
// Stage 4 (UrbanPiper): a small Pause control in the Orders screen's top bar. Staff pause delivery
// app orders for 15 min, 30 min, 1 hour or until they turn them back on (every app at once; the
// Back Office card can pause one app at a time). Calls urbanpiper-store-toggle.
// Shows only on a venue connected to UrbanPiper (the flag the Back Office card sets) and never on a
// training POS, which must not stop real orders.

import { useEffect, useState } from 'react';
import { useStore } from '../store';
import { getActiveLocationSync } from '../lib/supabase';
import { isTrainingMode } from '../lib/trainingMode';
import { isUrbanpiperConnected, getUrbanpiperPaused, setUrbanpiperPaused } from '../lib/deliveryAppPush';
import { urbanpiperPause, urbanpiperResume } from '../lib/urbanpiper';
import { PAUSE_CHOICES } from '../lib/urbanpiperPos.js';
import { localeTimeString } from '../lib/venueDates.js';
import { Icon } from './ServOSIcons';

const ICON_INLINE = { display: 'inline-block', verticalAlign: '-2px', marginRight: 4 };
const pill = (on) => ({
  padding: '5px 11px', borderRadius: 20, cursor: 'pointer', fontFamily: 'inherit', fontSize: 11, fontWeight: 700,
  background: on ? '#f59e0b22' : 'var(--bg3)', border: `1.5px solid ${on ? '#f59e0b' : 'var(--bdr)'}`,
  color: on ? '#b45309' : 'var(--t2)', whiteSpace: 'nowrap',
});

export default function DeliveryPauseControl() {
  const showToast = useStore((s) => s.showToast);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, setTick] = useState(0);
  // A timed pause runs out by itself: look again every half minute.
  useEffect(() => {
    const t = setInterval(() => setTick((x) => x + 1), 30_000);
    return () => clearInterval(t);
  }, []);

  const locId = getActiveLocationSync();
  if (!locId || isTrainingMode() || !isUrbanpiperConnected(locId)) return null;
  const paused = getUrbanpiperPaused(locId);

  const pause = async (choice) => {
    setOpen(false); setBusy(true);
    try {
      const r = await urbanpiperPause(locId, { minutes: choice.minutes });
      const until = choice.minutes ? new Date(Date.now() + choice.minutes * 60_000).toISOString() : null;
      setUrbanpiperPaused(locId, r?.paused || { until, platforms: [] });
      showToast?.(choice.minutes ? `Delivery app orders paused for ${choice.label}.` : 'Delivery app orders paused until you turn them back on.', 'warning', 5000);
    } catch (e) {
      showToast?.(`Could not pause delivery app orders. ${e?.message || ''}`.trim(), 'error', 8000);
    }
    setBusy(false);
  };
  const resume = async () => {
    setBusy(true);
    try {
      await urbanpiperResume(locId);
      setUrbanpiperPaused(locId, null);
      showToast?.('Delivery app orders are back on.', 'success');
    } catch (e) {
      showToast?.(`Could not turn delivery app orders back on. ${e?.message || ''}`.trim(), 'error', 8000);
    }
    setBusy(false);
  };

  if (paused) {
    const until = paused.until ? `until ${localeTimeString(new Date(paused.until), { hour: '2-digit', minute: '2-digit' })}` : '';
    return (
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }} data-delivery-paused>
        <span style={{ ...pill(true), cursor: 'default' }}><Icon name="pause" size={12} style={ICON_INLINE} />Delivery apps paused {until}</span>
        <button type="button" onClick={resume} disabled={busy} style={{ ...pill(false), color: '#16a34a', borderColor: '#16a34a66' }}>
          {busy ? 'Turning on' : 'Resume'}
        </button>
      </div>
    );
  }

  return (
    <div style={{ position: 'relative' }}>
      <button type="button" onClick={() => setOpen((v) => !v)} disabled={busy} aria-expanded={open} style={pill(false)}>
        <Icon name="pause" size={12} style={ICON_INLINE} />{busy ? 'Pausing' : 'Pause delivery apps'}
      </button>
      {open && (
        <div role="menu" style={{
          position: 'absolute', right: 0, top: 'calc(100% + 6px)', zIndex: 50, minWidth: 210, padding: 6,
          background: 'var(--bg2)', border: '1px solid var(--bdr2)', borderRadius: 10, boxShadow: '0 10px 30px rgba(0,0,0,.35)',
        }}>
          {PAUSE_CHOICES.map((c) => (
            <button key={c.id} type="button" role="menuitem" onClick={() => pause(c)} style={{
              display: 'block', width: '100%', textAlign: 'left', padding: '10px 12px', minHeight: 40, border: 'none', borderRadius: 8,
              background: 'transparent', color: 'var(--t1)', fontFamily: 'inherit', fontSize: 13, fontWeight: 600, cursor: 'pointer',
            }}>
              {c.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
