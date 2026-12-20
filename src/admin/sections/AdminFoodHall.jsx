// src/admin/sections/AdminFoodHall.jsx
//
// FOOD HALL release 1 (19 Dec 2026): the Company Admin card. Peter: "this will only be able to be
// turned on from the admin portal on a company level". ServOS picks the hall site (its QR code is
// the hall's QR code) and the venues in the hall, then switches it on. The database checks it all
// again (food_hall_admin_set) and the card always shows what the database answered.

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { createFoodHallAdmin, foodHallDraftCheck } from '../../lib/foodHall/foodHallAdmin';
import BetaTag from '../../components/BetaTag';

const api = createFoodHallAdmin(supabase);

const st = {
  card: { background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 12, padding: 20, marginBottom: 16, boxShadow: 'var(--sh)' },
  h: { fontSize: 14, fontWeight: 700, color: 'var(--t1)', marginBottom: 6 },
  sub: { fontSize: 12.5, color: 'var(--t3)', marginBottom: 14, lineHeight: 1.5 },
  btn: { padding: '7px 13px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit' },
  on: { background: 'var(--acc)', color: '#0b0c10' },
  ghost: { background: 'transparent', color: 'var(--t2)', border: '1px solid var(--bdr2)' },
  select: { width: '100%', padding: '8px 11px', borderRadius: 8, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t1)', fontSize: 13, fontFamily: 'inherit' },
  row: { display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderTop: '1px solid var(--bdr)', fontSize: 13, color: 'var(--t1)' },
  label: { fontSize: 12, fontWeight: 700, color: 'var(--t2)', margin: '12px 0 6px' },
  err: { fontSize: 12.5, color: 'var(--red)', marginTop: 10 },
  pill: { padding: '2px 8px', borderRadius: 20, fontSize: 11, fontWeight: 700 },
};

export default function AdminFoodHall({ org }) {
  const orgId = org?.id || null;
  const [db, setDb] = useState({ state: 'loading' });
  const [hallId, setHallId] = useState('');
  const [venueIds, setVenueIds] = useState([]);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!orgId) return undefined;
    let live = true;
    api.status(orgId).then((r) => {
      if (!live) return;
      setDb(r);
      if (r.state === 'ready') { setHallId(r.hallId); setVenueIds(r.venueIds); setError(''); }
    });
    return () => { live = false; };
  }, [orgId, reload]);

  const sites = useMemo(() => db.sites || [], [db.sites]);
  const nameOf = useMemo(() => Object.fromEntries(sites.map((s) => [s.id, s.name || 'Site'])), [sites]);
  const dirty = db.state === 'ready' && (hallId !== db.hallId || venueIds.join(',') !== db.venueIds.join(','));

  const save = async (on) => {
    const check = foodHallDraftCheck({ on, hallId, venueIds });
    if (!check.ok) { setError(check.words); return; }
    setWorking(true); setError('');
    const r = await api.save(orgId, { on, hallId, venueIds });
    setWorking(false);
    if (r.state === 'ready') { setDb(r); setHallId(r.hallId); setVenueIds(r.venueIds); }
    else setError(r.words || 'Could not save. Nothing was changed.');
  };

  const toggleVenue = (id) => setVenueIds((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));

  if (!orgId) return null;
  return (
    <div style={st.card} data-testid="admin-food-hall">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={st.h}>Food hall</div><BetaTag />
        {db.state === 'ready' && (
          <span style={{ ...st.pill, marginLeft: 'auto', background: db.enabled ? 'var(--grn-bg, rgba(34,197,94,.15))' : 'var(--bg3)', color: db.enabled ? 'var(--grn, #22c55e)' : 'var(--t3)' }}>
            {db.enabled ? 'On' : 'Off'}
          </span>
        )}
      </div>
      <div style={st.sub}>
        One QR code for several venues under one roof. Customers order from any venue in one basket and pay once.
        Each venue gets its own order on its own screens and printers. For now the whole payment lands in the hall site's card account.
      </div>

      {db.state === 'loading' && <div style={st.sub}>Loading…</div>}
      {db.state === 'missing' && <div style={st.sub}>Not installed yet: the food hall database file has not been run.</div>}
      {db.state === 'error' && (
        <div>
          <div style={st.err}>{db.words}</div>
          <button type="button" style={{ ...st.btn, ...st.ghost, marginTop: 10 }} onClick={() => { setDb({ state: 'loading' }); setReload((n) => n + 1); }}>Try again</button>
        </div>
      )}

      {db.state === 'ready' && (
        <>
          <div style={st.label}>Hall site (its QR code is the hall's QR code)</div>
          <select style={st.select} value={hallId} disabled={working}
            onChange={(e) => { const id = e.target.value; setHallId(id); setVenueIds((v) => v.filter((x) => x !== id)); }}>
            <option value="">Pick a site</option>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name || 'Site'}</option>)}
          </select>

          <div style={st.label}>Venues in the hall, in the order customers see them</div>
          {sites.filter((s) => s.id !== hallId).map((s) => {
            const n = venueIds.indexOf(s.id);
            return (
              <label key={s.id} style={{ ...st.row, cursor: working ? 'default' : 'pointer' }}>
                <input type="checkbox" checked={n >= 0} disabled={working} onChange={() => toggleVenue(s.id)} />
                <span style={{ flex: 1 }}>{s.name || 'Site'}</span>
                {n >= 0 && <span style={{ color: 'var(--t3)', fontSize: 12 }}>{n + 1}</span>}
              </label>
            );
          })}
          {venueIds.length > 0 && (
            <div style={{ ...st.sub, marginTop: 8 }}>Order: {venueIds.map((id) => nameOf[id] || 'Site').join(', ')}</div>
          )}

          <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
            {db.enabled ? (
              <>
                {dirty && <button type="button" style={{ ...st.btn, ...st.on }} disabled={working} onClick={() => save(true)}>Save changes</button>}
                <button type="button" style={{ ...st.btn, ...st.ghost }} disabled={working} onClick={() => save(false)}>Switch off</button>
              </>
            ) : (
              <>
                <button type="button" style={{ ...st.btn, ...st.on }} disabled={working} onClick={() => save(true)}>Switch on</button>
                {dirty && <button type="button" style={{ ...st.btn, ...st.ghost }} disabled={working} onClick={() => save(false)}>Save, keep off</button>}
              </>
            )}
          </div>
          {error && <div style={st.err}>{error}</div>}
          {db.enabled && <GiftMoves orgId={orgId} nameOf={nameOf} />}
        </>
      )}
    </div>
  );
}

const MOVE_WORDS = { to_send: 'Waiting', sending: 'Sending', sent: 'Sent', failed: 'Failed, will retry', carried: 'Given back, taken off the next move', netted: 'Taken off', check: 'Check with Adyen' };
const MOVE_COLOR = { sent: 'var(--grn, #2e7d32)', failed: 'var(--red)', carried: 'var(--t3)', netted: 'var(--t3)' };

// Part 3: gift money moved each night from where the gift card money is kept to the counter it
// was spent at. Read only; the nightly job sends and retries.
function GiftMoves({ orgId, nameOf }) {
  const [g, setG] = useState(null);
  useEffect(() => {
    let live = true;
    api.giftStatus(orgId).then((r) => { if (live) setG(r); });
    return () => { live = false; };
  }, [orgId]);
  if (!g) return null;
  if (!g.ok) return g.missing ? null : <div style={st.err}>Gift money moved: {g.error}</div>;
  const from = (src) => (src === 'hall_gift' ? 'Hall gift account' : src === 'hall' ? 'Hall account' : (nameOf[String(src).slice(6)] || 'A counter'));
  const fmt = (m, c) => { try { return new Intl.NumberFormat('en-GB', { style: 'currency', currency: c || 'GBP' }).format(m / 100); } catch { return (m / 100).toFixed(2); } };
  return (
    <div style={{ marginTop: 18 }}>
      <div style={st.label}>Gift money moved</div>
      <div style={st.sub}>
        {g.account ? 'Gift cards sold at the hall are kept in the hall gift account until they are spent.' : 'The hall gift account is being set up (within half an hour of switching on).'}
        {' '}Each night, gift card money spent at a counter moves to that counter.
      </div>
      {(g.toCheck || []).map((n) => (
        <div key={`chk-${n.business_date}`} style={{ ...st.sub, color: 'var(--red, #c0392b)' }}>
          Check by hand, {n.business_date}: some gift card money could not be matched to where it came from, so it was not moved. {n.note}
        </div>
      ))}
      {g.transfers.length === 0 ? <div style={st.sub}>Nothing moved yet.</div> : g.transfers.map((t) => (
        <div key={t.id} style={st.row}>
          <span style={{ width: 86, color: 'var(--t3)', fontVariantNumeric: 'tabular-nums' }}>{t.business_date}</span>
          <span style={{ flex: 1 }}>{nameOf[t.venue_location_id] || 'A counter'}<span style={{ color: 'var(--t3)' }}> from {from(t.source)}</span></span>
          <span style={{ fontVariantNumeric: 'tabular-nums' }}>{fmt(t.sent_minor ?? t.amount_minor, t.currency)}</span>
          <span style={{ ...st.pill, color: MOVE_COLOR[t.status] || 'var(--t2)', border: '1px solid var(--bdr2)' }} title={t.last_error || ''}>{MOVE_WORDS[t.status] || t.status}</span>
        </div>
      ))}
    </div>
  );
}
