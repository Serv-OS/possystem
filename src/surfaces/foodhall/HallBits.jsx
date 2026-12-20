// src/surfaces/foodhall/HallBits.jsx
//
// FOOD HALL screens (5.12.330): small pieces the hall page and its order page share. A kitchen's
// logo (its own logo from Menu appearance, else its initials on its brand colour), the table
// number sheet, and the order progress for each kitchen after paying.

import { useEffect, useState } from 'react';
import { publicRead } from '../../lib/publicOrderClient';
import { kitchenInitials, inkOn } from '../../lib/foodHall/hallHome';
import { hallTableNumber } from '../../lib/foodHall/hallOrder';

export function KitchenLogo({ v, size = 48, className = 'fh-logo' }) {
  const [bad, setBad] = useState(false);
  const brand = v?.brand || '#2a3036';
  const style = { width: size, height: size, background: v?.logo && !bad ? '#fff' : brand, color: inkOn(brand), fontSize: Math.round(size / 3) };
  return (
    <span className={className} style={style} aria-hidden="true">
      {v?.logo && !bad ? <img src={v.logo} alt="" loading="lazy" onError={() => setBad(true)} /> : kitchenInitials(v?.name)}
    </span>
  );
}

export function TableSheet({ value, onSave, onClose }) {
  const [t, setT] = useState(hallTableNumber(value));
  const save = () => { const n = hallTableNumber(t); if (n) onSave(n); };
  return (
    <div className="fh-sheetbg" role="dialog" aria-modal="true" aria-labelledby="fh-table-h" onClick={onClose}>
      <div className="fh-sheet" onClick={(e) => e.stopPropagation()}>
        <h3 id="fh-table-h">Your table number</h3>
        <div className="fh-note">It is on the sign on your table, next to the QR code.</div>
        <div className="fh-field">
          <input aria-label="Table number" value={t} onChange={(e) => setT(e.target.value)} inputMode="text" autoFocus maxLength={16}
            onKeyDown={(e) => { if (e.key === 'Enter') save(); }} style={{ fontSize: 24, fontWeight: 700, textAlign: 'center' }} />
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
          <button type="button" className="fh-ghost" style={{ flex: 1 }} onClick={onClose}>Cancel</button>
          <button type="button" className="fh-pay" style={{ flex: 2 }} disabled={!hallTableNumber(t)} onClick={save}>Save</button>
        </div>
      </div>
    </div>
  );
}

// received -> prep -> ready -> collected. A table order is "on its way" when ready, "with you" when done.
const STAGE = { received: 0, prep: 1, ready: 2, collected: 3, completed: 3, done: 3 };

// Each kitchen's own tracking token (it keeps working after the POS clears the order); an order
// placed before that has only the last 4 phone digits, which stop answering once it is cleared.
// So after 6 answers in a row with nothing, the page stops asking and keeps the last state.
const MISSES_BEFORE_STOP = 6;

function useTrackRow(opsId, ref, key) {
  const [row, setRow] = useState(null);
  const [gone, setGone] = useState(false);
  useEffect(() => {
    if (!opsId || !ref || !key) return undefined;
    let alive = true;
    let timer = null;
    let misses = 0;
    const once = async () => {
      const { data } = await publicRead('order_track_row', { p_location_id: String(opsId), p_ref: String(ref), p_key: String(key) });
      if (!alive) return;
      if (data) { setRow(data); misses = 0; } else misses += 1;
      const done = data && STAGE[String(data.status || '')] === 3;
      if (misses >= MISSES_BEFORE_STOP) { setGone(true); return; }
      if (!done) timer = setTimeout(once, 8000);
    };
    once();
    return () => { alive = false; if (timer) clearTimeout(timer); };
  }, [opsId, ref, key]);
  return { row, gone };
}

function KitchenProgress({ p, v, track }) {
  const { row, gone } = useTrackRow(p.opsId, p.ref, p.token || track.key);
  // No answer any more: the kitchen has finished with it (cleared from its screen).
  const status = gone && row && STAGE[String(row.status || '')] >= 2 ? 'collected' : String(row?.status || 'prep');
  const lost = gone && !(row && STAGE[String(row.status || '')] >= 2);   // no answer and never ready: do not guess
  const cancelled = /cancel|void|refund/.test(status);
  const stage = STAGE[status] ?? 1;
  const table = !!track.table;
  const labels = ['Received', 'Cooking', table ? 'On its way' : 'Ready', table ? 'With you' : 'Collected'];
  const headline = lost ? 'Please ask a member of staff for an update.'
    : cancelled ? 'Cancelled by the kitchen. Please ask a member of staff.'
    : stage >= 3 ? (table ? 'Brought to your table' : 'Collected')
      : stage === 2 ? (table ? `Ready, coming to table ${track.table}` : 'Ready: collect it from the counter')
        : 'Being made';
  return (
    <div className="fh-track">
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <KitchenLogo v={v} size={38} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <b style={{ display: 'block', fontSize: 16 }}>{v?.name || p.name}</b>
          <span style={{ fontSize: 14, color: cancelled ? '#b3261e' : '#4a525a', fontWeight: stage === 2 ? 700 : 400 }}>{headline}</span>
        </div>
        <span style={{ fontSize: 13, color: '#6f7881' }}>{p.ref}</span>
      </div>
      {!cancelled && (
        <>
          <div className="fh-steps" aria-hidden="true">
            {labels.map((l, i) => <i key={l} className={i < stage || stage === 3 ? 'done' : i === stage ? 'now' : ''} />)}
          </div>
          <div className="fh-steplbl">{labels.map((l, i) => <span key={l} className={i === Math.min(stage, 3) ? 'on' : ''}>{l}</span>)}</div>
        </>
      )}
    </div>
  );
}

export function HallTracker({ track, venues, onMore, money }) {
  const byId = Object.fromEntries((venues || []).map((v) => [v.opsId, v]));
  const paid = (track.placed || []).reduce((a, p) => a + p.amountMinor, 0);
  const n = (track.placed || []).length;
  return (
    <div className="fh-page">
      <div className="fh-ptop"><h2>Order {track.hallRef}</h2></div>
      <div className="fh-pbody">
        <div className="fh-card">
          <div style={{ fontFamily: '"Archivo","Arial Narrow",system-ui,sans-serif', fontWeight: 850, fontSize: 22 }}>
            {track.name ? `Thanks ${track.name.split(' ')[0]}, ` : 'Thank you, '}{n === 1 ? '1 kitchen is on it' : `${n} kitchens are on it`}
          </div>
          <div className="fh-note" style={{ marginTop: 6 }}>
            {track.table ? `Each kitchen brings its food to table ${track.table}.` : 'We text you as each kitchen\u2019s food is ready. Collect it from that counter.'} Paid {money(paid / 100)}{track.paidGift > 0 ? `, ${money(track.paidGift / 100)} of it by gift card` : ''}.
          </div>
        </div>
        {(track.placed || []).map((p) => <KitchenProgress key={p.ref} p={p} v={byId[p.opsId]} track={track} />)}
        {(track.refused || []).length > 0 && (
          <div className="fh-card">
            <h3>Not charged</h3>
            {track.refused.map((r) => (
              <div key={r.name} className="fh-note" style={{ marginTop: 6 }}>
                <b>{r.name}</b> could not take its part ({money(r.amountMinor / 100)}), so you have not been charged for it.{r.giftMinor > 0 ? ' The gift card part goes back on your gift card.' : ''}
              </div>
            ))}
          </div>
        )}
        <button type="button" className="fh-pay" onClick={onMore}>Order more</button>
      </div>
    </div>
  );
}
