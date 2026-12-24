// src/components/StatusDrawerOrderingClosed.jsx
// 5.12.345 Close ordering early, in the POS Status drawer. A manager closes this site's kiosks,
// online orders or QR orders for the rest of the trading day, or opens them again, with their
// manager PIN (checked by the database, set_ordering_closed). It opens again by itself when the next
// trading day starts. Opening hours are not touched. Rules and words: lib/orderingClosed.js.
//
// Only the ways of ordering this site uses are shown: kiosks when a kiosk is paired here, online and
// QR when they are switched on in Back Office. One that is closed right now always shows.

import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../store';
import { supabase, platformSupabase, getLocationId } from '../lib/supabase';
import { ORDERING_CHANNELS, CHANNEL_WORDS, fetchOrderingClosed, closedUntilFor, setOrderingClosed, dayStartText } from '../lib/orderingClosed';
import { opensWords } from '../lib/venueDates';
import ManagerPinPrompt from './ManagerPinPrompt';
import { Icon } from './ServOSIcons';

const card = { padding: '10px 12px', background: 'var(--bg3)', borderRadius: 10, border: '1px solid var(--bdr)' };
const small = { fontSize: 10, color: 'var(--t4)' };
const btn = (primary) => ({ padding: '6px 12px', borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit', fontSize: 11, fontWeight: 700, flexShrink: 0,
  background: primary ? 'var(--acc)' : 'var(--bg4)', border: primary ? 'none' : '1px solid var(--bdr)', color: primary ? '#0b0c10' : 'var(--t2)' });

/** Which ways of ordering the site uses. A read that fails shows the switch rather than hiding it. */
async function channelsInUse(opsId) {
  const used = { kiosk: true, online: true, qr: true };
  try {
    const { data, error } = await supabase.from('devices').select('id, status').eq('location_id', opsId).eq('type', 'kiosk');
    if (!error) used.kiosk = (data || []).some((d) => !['removed', 'unpaired'].includes(String(d.status || '')));
  } catch { /* keep it shown */ }
  try {
    if (platformSupabase) {
      const { data, error } = await platformSupabase.from('locations').select('online_enabled, qr_enabled').eq('ops_location_id', opsId).maybeSingle();
      if (!error && data) { used.online = !!data.online_enabled; used.qr = !!data.qr_enabled; }
    }
  } catch { /* keep them shown */ }
  return used;
}

export default function StatusDrawerOrderingClosed() {
  const venue = useStore((s) => s.locationConfig);
  const tz = venue?.timezone || 'Europe/London';
  const [loc, setLoc] = useState(null);
  const [s, setS] = useState({ loading: true, closed: {}, used: null, error: '' });
  const [ask, setAsk] = useState(null);       // { channels, close, error }
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState('');
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  const load = useCallback(async () => {
    const id = loc || await getLocationId().catch(() => null);
    if (!live.current) return;
    if (!id) { setS({ loading: false, closed: {}, used: null, error: 'This POS is not paired to a site.' }); return; }
    if (!loc) setLoc(id);
    const [closed, used] = await Promise.all([fetchOrderingClosed(supabase, id), channelsInUse(id)]);
    if (!live.current) return;
    setS({ loading: false, closed: closed || {}, used, error: closed ? '' : 'Could not check what is closed. Close this panel and open it again to try again.' });
  }, [loc]);
  useEffect(() => { load(); }, [load]);

  const send = async (pin) => {
    if (!ask || busy) return;
    setBusy(true);
    const r = await setOrderingClosed(supabase, { opsLocationId: loc, channels: ask.channels, close: ask.close, pin, dayStart: dayStartText(venue?.businessDayStart) });
    if (!live.current) return;
    setBusy(false);
    if (!r.ok) { setAsk((a) => (a ? { ...a, error: r.error } : a)); return; }
    const names = ask.channels.map((c) => CHANNEL_WORDS[c]).join(', ');
    setDone(ask.close ? `${names} closed. Approved by ${r.by}.` : `${names} open again. Approved by ${r.by}.`);
    setAsk(null);
    setS((p) => ({ ...p, closed: r.state, error: '' }));
  };

  if (s.loading) return <div style={{ ...small, padding: '4px 0' }}>Checking...</div>;
  if (!loc) return <div style={{ ...small, padding: '4px 0' }}>{s.error}</div>;

  const shown = ORDERING_CHANNELS.filter((c) => s.used?.[c] || closedUntilFor(s.closed, c));
  if (!shown.length) {
    return <div style={{ ...small, padding: '4px 0' }}>This site has no kiosks, online orders or QR orders to close.</div>;
  }
  const openOnes = shown.filter((c) => !closedUntilFor(s.closed, c));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div style={{ ...small, color: 'var(--t3)', lineHeight: 1.45 }}>
        Stop taking orders for the rest of today. Each one opens again by itself when the next trading day starts. Opening hours do not change. A manager PIN is needed.
      </div>
      <div style={card}>
        {shown.map((c, i) => {
          const until = closedUntilFor(s.closed, c);
          return (
            <div key={c} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', borderTop: i ? '1px solid var(--bdr)' : 'none' }}>
              <span style={{ color: until ? 'var(--red)' : 'var(--grn)', flexShrink: 0 }}><Icon name={until ? 'moon' : 'check'} size={13} /></span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--t1)' }}>{CHANNEL_WORDS[c]}</div>
                <div style={{ ...small, color: until ? 'var(--red)' : 'var(--t4)' }}>
                  {until ? `Closed. Opens again ${opensWords(until, tz)}` : 'Open as normal'}
                </div>
              </div>
              {until
                ? <button type="button" style={btn(false)} onClick={() => { setDone(''); setAsk({ channels: [c], close: false, error: null }); }}>Open again</button>
                : <button type="button" style={btn(true)} onClick={() => { setDone(''); setAsk({ channels: [c], close: true, error: null }); }}>Close for today</button>}
            </div>
          );
        })}
      </div>
      {openOnes.length > 1 && (
        <button type="button" style={{ ...btn(true), alignSelf: 'flex-start' }}
          onClick={() => { setDone(''); setAsk({ channels: openOnes, close: true, error: null }); }}>
          Close all for today
        </button>
      )}
      {done && <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--grn)' }}>{done}</div>}
      {s.error && <div style={{ fontSize: 11, color: 'var(--red)' }}>{s.error}</div>}
      {ask && (
        <ManagerPinPrompt
          words={ask.close
            ? `Close ${ask.channels.map((c) => CHANNEL_WORDS[c].toLowerCase()).join(', ')} for the rest of today? They open again by themselves when the next trading day starts.`
            : `Open ${ask.channels.map((c) => CHANNEL_WORDS[c].toLowerCase()).join(', ')} again now?`}
          confirmWord={ask.close ? 'Close' : 'Open'}
          error={ask.error} busy={busy}
          onCancel={() => { if (!busy) setAsk(null); }} onPin={send} />
      )}
    </div>
  );
}
