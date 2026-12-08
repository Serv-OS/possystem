// src/surfaces/shared/AiAlertsControl.jsx (5.12.234, AI Manager release 2)
//
// "Alerts on this phone / computer": the AI taps you on the shoulder when something needs you.
// Back Office (AI Manager), the Owner app's To do sheet, the Manager app's Home. Built to the
// ServOS Design Language v1 (8 Dec 2026): 17px words, 48px buttons, one main green button, the
// buttons say what happens. Icons, never emoji. UK English, no dashes.

import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { Icon } from '../../components/ServOSIcons';
import { alertKind, savedAlerts, checkAlerts, turnOnAlerts, turnOffAlerts, ALERT_CHOICES } from '../../lib/aiAlerts';

const realInvoke = supabase ? (name, opts) => supabase.functions.invoke(name, opts) : null;

const btn = (main) => ({
  minHeight: 48, padding: '0 20px', borderRadius: 12, fontSize: 16, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer',
  display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8,
  ...(main
    ? { background: 'var(--grn, #15C26A)', color: '#06130C', border: '2px solid transparent', boxShadow: '0 2px 0 rgba(0,0,0,.18)' }
    : { background: 'var(--bg2, transparent)', color: 'var(--t1)', border: '2px solid var(--bdr2, var(--bdr))' }),
});

/**
 * @param {{ opsLocationId?: string|null, pin?: string|null, where?: 'computer'|'phone', ownerApp?: boolean, invoke?: Function }} props
 *   invoke: the server call (Supabase functions.invoke); only a check page passes its own.
 */
export default function AiAlertsControl({ opsLocationId = null, pin = null, where = 'phone', ownerApp = false, invoke = realInvoke }) {
  const kind = invoke ? alertKind() : 'none';
  const [state, setState] = useState(() => { const s = savedAlerts(); return { on: !!s, level: s?.level || 'all', checked: false }; });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const ctx = { opsLocationId, pin };

  useEffect(() => {
    let live = true;
    if (!invoke || kind === 'none' || !savedAlerts()) return undefined;
    checkAlerts(invoke, ctx).then((r) => { if (live && r.ok) setState({ on: r.on, level: r.level || 'all', checked: true, needsUpdate: r.needsUpdate }); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opsLocationId, pin]);

  const here = where === 'computer' ? 'this computer' : 'this phone';

  if (kind === 'none') {
    return (
      <Box>
        <Title on={false} />
        <p style={{ margin: 0, fontSize: 15.5, color: 'var(--t2, var(--t3))', lineHeight: 1.5 }}>
          {ownerApp
            ? 'Alerts come with the next Owner app update. Until then, open Back Office in a browser and turn them on there.'
            : 'This browser cannot show alerts. Try Chrome, Edge or Safari.'}
        </p>
      </Box>
    );
  }

  const go = async (level) => {
    setBusy(true); setMsg('');
    const r = await turnOnAlerts(invoke, level, ctx);
    setBusy(false);
    if (r.ok) { setState({ on: true, level, checked: true }); setMsg(level === 'urgent' ? 'Done. Only urgent things from now on.' : `Done. ${here[0].toUpperCase()}${here.slice(1)} will get an alert when something needs you.`); }
    else setMsg(r.message || 'That did not work. Try again.');
  };
  const stop = async () => {
    setBusy(true); setMsg('');
    const r = await turnOffAlerts(invoke, ctx);
    setBusy(false);
    if (r.ok) { setState({ on: false, level: 'all', checked: true }); setMsg('Alerts are off. Items still wait here for you.'); }
    else setMsg(r.message || 'That did not work. Try again.');
  };

  return (
    <Box>
      <Title on={state.on} />
      {!state.on ? (
        <>
          <p style={{ margin: 0, fontSize: 15.5, color: 'var(--t2, var(--t3))', lineHeight: 1.5 }}>
            Get a tap on the shoulder on {here} when the AI needs a Yes or No. One alert at a time, never a flood, and only while the venue is open (urgent things any time).
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" disabled={busy} onClick={() => go('all')} style={btn(true)}><Icon name="bell" size={18} /> {busy ? 'Turning on' : 'Turn on alerts'}</button>
            <button type="button" disabled={busy} onClick={() => go('urgent')} style={btn(false)}>Only urgent things</button>
          </div>
        </>
      ) : (
        <>
          <div role="radiogroup" aria-label="Which alerts" style={{ display: 'grid', gap: 8 }}>
            {ALERT_CHOICES.map((c) => {
              const sel = state.level === c.level;
              return (
                <button key={c.level} type="button" role="radio" aria-checked={sel} disabled={busy || sel} onClick={() => go(c.level)}
                  style={{ textAlign: 'left', minHeight: 56, padding: '10px 14px', borderRadius: 12, fontFamily: 'inherit', cursor: sel ? 'default' : 'pointer',
                    border: `2px solid ${sel ? 'var(--grn, #15C26A)' : 'var(--bdr2, var(--bdr))'}`, background: sel ? 'var(--grn-d, rgba(21,194,106,.14))' : 'transparent', color: 'var(--t1)',
                    display: 'flex', alignItems: 'center', gap: 12 }}>
                  <span aria-hidden style={{ width: 20, height: 20, borderRadius: 999, flexShrink: 0, border: `2px solid ${sel ? 'var(--grn, #15C26A)' : 'var(--t3)'}`, display: 'grid', placeItems: 'center' }}>
                    {sel && <span style={{ width: 10, height: 10, borderRadius: 999, background: 'var(--grn, #15C26A)' }} />}
                  </span>
                  <span>
                    <span style={{ display: 'block', fontSize: 16, fontWeight: 700 }}>{c.label}</span>
                    <span style={{ display: 'block', fontSize: 14, color: 'var(--t3)' }}>{c.sub}</span>
                  </span>
                </button>
              );
            })}
          </div>
          <div><button type="button" disabled={busy} onClick={stop} style={{ ...btn(false), minHeight: 44, border: 0, background: 'transparent', color: 'var(--t2, var(--t1))', textDecoration: 'underline', textUnderlineOffset: 4, padding: '0 4px' }}>Turn alerts off on {here}</button></div>
        </>
      )}
      {state.needsUpdate && <p style={{ margin: 0, fontSize: 14, color: 'var(--t3)' }}>Alerts start once the database update 20270113a is run.</p>}
      {msg && <p role="status" style={{ margin: 0, fontSize: 15, fontWeight: 600, color: 'var(--t1)' }}>{msg}</p>}
    </Box>
  );
}

function Box({ children }) {
  return <div style={{ display: 'grid', gap: 12 }}>{children}</div>;
}

function Title({ on }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <span aria-hidden style={{ width: 36, height: 36, borderRadius: 10, display: 'grid', placeItems: 'center', background: on ? 'var(--grn-d, rgba(21,194,106,.14))' : 'var(--bg2, rgba(127,127,127,.12))', color: on ? 'var(--grn, #15C26A)' : 'var(--t3)' }}>
        <Icon name="bell" size={18} />
      </span>
      <span style={{ fontSize: 18, fontWeight: 700 }}>Alerts</span>
      <span style={{ marginLeft: 'auto', fontSize: 14, fontWeight: 700, padding: '4px 10px', borderRadius: 999,
        background: on ? 'var(--grn-d, rgba(21,194,106,.14))' : 'transparent', color: on ? 'var(--grn, #15C26A)' : 'var(--t3)', border: on ? 0 : '1px solid var(--bdr)' }}>
        {on ? 'On' : 'Off'}
      </span>
    </div>
  );
}
