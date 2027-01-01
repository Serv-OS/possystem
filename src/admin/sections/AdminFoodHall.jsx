// src/admin/sections/AdminFoodHall.jsx
//
// FOOD HALL release 1 (19 Dec 2026): the Company Admin card. Peter: "this will only be able to be
// turned on from the admin portal on a company level". ServOS picks the hall site (its QR code is
// the hall's QR code) and the venues in the hall, then switches it on. The database checks it all
// again (food_hall_admin_set) and the card always shows what the database answered.

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { createFoodHallAdmin, foodHallDraftCheck, rentProblem, rentFromDates, rentFromWords } from '../../lib/foodHall/foodHallAdmin';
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
        Each venue gets its own order on its own screens and printers. The card is charged only for the orders each venue takes, and each venue's share, less its own card fee, goes straight to its own card account. Gift card money spent at a venue moves to it each night.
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
          <div style={st.label}>Office site (no menu of its own: its ordering link and QR code open the hall page with every kitchen; head office signs in here)</div>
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
          {db.venueIds.length > 0 && <HallScreenSettings key={db.venueIds.join(',')} orgId={orgId} db={db} nameOf={nameOf} onSaved={setDb} />}
          {db.enabled && <GiftMoves orgId={orgId} nameOf={nameOf} />}
        </>
      )}
    </div>
  );
}

// 5.12.330: what customers see on the hall page. Ways to order (at least one on), whether closed
// kitchens show, and each kitchen's tile words. Saved with food_hall_admin_settings.
function HallScreenSettings({ orgId, db, nameOf, onSaved }) {
  const start = () => ({
    tableService: db.tableService, counterCollect: db.counterCollect, showClosed: db.showClosed,
    venueText: Object.fromEntries(db.venueIds.map((id) => [id, {
      tagline: db.venueText?.[id]?.tagline || '', cuisine: db.venueText?.[id]?.cuisine || '',
      ...(db.rentReady ? { rent: db.venueText?.[id]?.rent || '' } : {}),
    }])),
    // Only sites still in this company: a ticked site that left (moved or closed) would have no
    // box to untick and would make every later save refused, so it drops off on the next Save.
    ...(db.rentReady ? { reportSites: (db.reportSites || []).filter((id) => (db.sites || []).some((x) => String(x.id) === String(id))).sort() } : {}),
  });
  // A hall with no site ticked for the report gets its office site ticked here, ready to Save.
  const [d, setD] = useState(() => {
    const s0 = start();
    return s0.reportSites && !s0.reportSites.length && db.hallId ? { ...s0, reportSites: [String(db.hallId)] } : s0;
  });
  const [working, setWorking] = useState(false);
  const [msg, setMsg] = useState('');
  // 5.12.355: the day each kitchen's % counts from (dated rates; read again after every save). None
  // before the SQL runs: the boxes work as before.
  const [fromOf, setFromOf] = useState({});
  useEffect(() => {
    if (!db.rentReady) return undefined;
    let live = true;
    api.rentRates(orgId).then((r) => { if (live && r.ok) setFromOf(rentFromDates(r.rates, new Date().toISOString().slice(0, 10))); });
    return () => { live = false; };
  }, [orgId, db]);
  const dirty = JSON.stringify(d) !== JSON.stringify(start());
  const setText = (id, k, v) => setD((x) => ({ ...x, venueText: { ...x.venueText, [id]: { ...x.venueText[id], [k]: v } } }));
  const flip = (k) => setD((x) => {
    const n = { ...x, [k]: !x[k] };
    return n.tableService || n.counterCollect ? n : x;   // one way to order always stays on
  });
  const save = async () => {
    const bad = Object.values(d.venueText).map((t) => rentProblem(t?.rent)).find(Boolean);
    if (bad) { setMsg(bad); return; }
    setWorking(true); setMsg('');
    let r = await api.saveSettings(orgId, d);
    // The sites that show the rent report save on their own call; only sent when changed.
    if (r.state === 'ready' && d.reportSites && JSON.stringify(d.reportSites) !== JSON.stringify(start().reportSites)) {
      const r2 = await api.saveReportSites(orgId, d.reportSites);
      if (r2.state !== 'ready') {
        onSaved(r); setWorking(false);
        setMsg(`Saved, but the report sites were not: ${r2.words || 'could not save them'}.`);
        return;
      }
      r = r2;
    }
    setWorking(false);
    if (r.state === 'ready') { onSaved(r); setMsg('Saved.'); }
    else setMsg(r.words || 'Could not save. Nothing was changed.');
  };
  const flipSite = (id) => setD((x) => ({ ...x, reportSites: (x.reportSites.includes(id) ? x.reportSites.filter((s) => s !== id) : [...x.reportSites, id]).sort() }));
  return (
    <div style={{ marginTop: 18 }}>
      <div style={st.label}>What customers see</div>
      {[['tableService', 'Bring to the table', "The customer gives a table number (filled in from the table's QR code). Each kitchen's food is taken to the table."],
        ['counterCollect', 'Collect at the counter', "The customer is texted as each kitchen's part is ready."],
        ['showClosed', 'Show closed kitchens', 'Greyed out with the time they open, so people can still look at the menu.']].map(([k, title, words]) => (
        <label key={k} style={{ ...st.row, cursor: 'pointer', alignItems: 'flex-start' }}>
          <input type="checkbox" checked={!!d[k]} disabled={working} onChange={() => flip(k)} style={{ marginTop: 3 }} />
          <span style={{ flex: 1 }}><b>{title}</b><br /><span style={{ color: 'var(--t3)', fontSize: 12 }}>{words}</span></span>
        </label>
      ))}
      <div style={st.label}>Each kitchen's tile</div>
      {db.venueIds.map((id) => (
        <div key={id} style={{ ...st.row, flexWrap: 'wrap' }}>
          <span style={{ width: 150, fontWeight: 700 }}>{nameOf[id] || 'Site'}</span>
          <input style={{ ...st.select, flex: 2, minWidth: 180 }} value={d.venueText[id]?.tagline || ''} maxLength={120} disabled={working}
            placeholder="Short description, e.g. Wood fired sourdough pizza" onChange={(e) => setText(id, 'tagline', e.target.value)} />
          <input style={{ ...st.select, flex: 1, minWidth: 110 }} value={d.venueText[id]?.cuisine || ''} maxLength={30} disabled={working}
            placeholder="Food type, e.g. Pizza" onChange={(e) => setText(id, 'cuisine', e.target.value)} />
        </div>
      ))}
      <div style={{ ...st.sub, marginTop: 8 }}>Logo, colours and picture come from each kitchen's own Back Office, Menu appearance.</div>
      <div style={st.label}>Rent (Back Office, Reports, Food hall rent)</div>
      {db.rentReady ? (
        <>
          {db.venueIds.map((id) => (
            <div key={id} style={st.row}>
              <span style={{ width: 150, fontWeight: 700 }}>{nameOf[id] || 'Site'}</span>
              <input style={{ ...st.select, width: 90 }} value={d.venueText[id]?.rent ?? ''} inputMode="decimal" disabled={working}
                placeholder="e.g. 15" aria-label={`Rent percent for ${nameOf[id] || 'this kitchen'}`} onChange={(e) => setText(id, 'rent', e.target.value)} />
              <span style={{ color: 'var(--t3)' }}>% of net sales{fromOf[id]?.from && fromOf[id].percent != null ? `, from ${rentFromWords(fromOf[id].from)}` : ''}</span>
            </div>
          ))}
          <div style={{ ...st.sub, marginTop: 8 }}>Net sales are after VAT or sales tax, discounts and refunds. Tips and service charge are left out. The rent is the office site's takings (its labour % is measured against it) and goes to Xero and QuickBooks as rent income from the office site; no money is moved between accounts. A change counts from today: days already gone keep the % they had. Leave a box empty for no rent.</div>
          <div style={st.label}>Show the rent report at</div>
          {(db.sites || []).map((site) => (
            <label key={site.id} style={{ ...st.row, cursor: 'pointer' }}>
              <input type="checkbox" checked={d.reportSites.includes(String(site.id))} disabled={working} onChange={() => flipSite(String(site.id))} />
              <span>{site.name || 'Site'}{String(site.id) === String(db.hallId) ? ' (office site)' : ''}</span>
            </label>
          ))}
          <div style={{ ...st.sub, marginTop: 8 }}>Only the sites ticked here get Reports, Food hall rent in their Back Office, and only for logins that can open that site and its Reports. Nothing shows while the food hall is switched off.</div>
        </>
      ) : (
        <div style={st.sub}>Rent needs a ServOS database update first (20261230b).</div>
      )}
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <button type="button" style={{ ...st.btn, ...st.on, opacity: dirty ? 1 : 0.5 }} disabled={working || !dirty} onClick={save}>Save</button>
        {msg && <span style={{ fontSize: 12.5, color: msg === 'Saved.' ? 'var(--grn, #2e7d32)' : 'var(--red)' }}>{msg}</span>}
      </div>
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
