// src/surfaces/bookings/BookScreen.jsx
//
// The three-column booking flow (README §3). Covers + time chips (pacing-aware,
// manager override on a full slot), ranked candidates from the optimiser with
// the FULL generated reasons list, then guest search (CRM), payment options
// (display only, Phase 5 charges nothing) and the atomic confirm. On
// {ok:false, tableId} (the create RPC lost the race) we say so plainly and
// re-run suggestions rather than optimistically writing (OPTIMISER.md rule).

import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../store';
// 16 Oct 2026 (v5.11.70 host tools): guest tags and the manager PIN for a pacing override.
import GuestTags from './GuestTags.jsx';
import ManagerPinPrompt from './ManagerPinPrompt.jsx';
import { toMin, toHM, turnFor, serviceSlots, dayNotice } from '../../lib/bookings/optimiser.js';
import {
  mono, tintBg, tintBd, rulesOf, initialsOf, Chip, SectionTitle } from './bits.jsx';
import { useVenueClock } from './useVenueClock.js';
import { showPhone } from '../../lib/regionPack';   // 5.12.212: (801) 555-1234 at a US venue
import { storedTime } from '../../lib/venueDates.js';   // 5.12.313: the venue's way
import { activeText } from '../../lib/venueWords.js';   // 5.12.313: UK and US words

const COVERS = [1, 2, 3, 4, 5, 6, 7, 8, 10, 12];

export default function BookScreen({ onBooked }) {
  const bookingsDate = useStore((st) => st.bookingsDate);
  const setBookingsDate = useStore((st) => st.setBookingsDate);
  const bookings = useStore((s) => s.bookings) || [];
  const tables = useStore((s) => s.tables) || [];
  const bookingRules = useStore((s) => s.bookingRules);
  const rules = rulesOf(bookingRules);
  // 16 Oct 2026: the venue's today, never the iPad's (audit item 8).
  const { ymd: venueYmd } = useVenueClock();

  const [party, setParty] = useState(2);
  const [time, setTime] = useState(null);
  const [pick, setPick] = useState(0);
  const [overrideBy, setOverrideBy] = useState(null);
  const [guestQ, setGuestQ] = useState('');
  const [results, setResults] = useState([]);
  const [guest, setGuest] = useState(null);
  const [walkIn, setWalkIn] = useState(false);
  const [note, setNote] = useState('');
  const [taken, setTaken] = useState(null);   // table id that was taken mid-flight
  const [err, setErr] = useState('');
  const [saving, setSaving] = useState(false);
  const [refresh, setRefresh] = useState(0);  // bump to re-run suggestions after a race
  const [askPin, setAskPin] = useState(false); // 16 Oct 2026: manager PIN for the pacing override

  // ── time chips across the service window ────────────────────────────────────
  // 16 Oct 2026 (service periods): the chosen day's services (lunch and dinner, last seating,
  // closed days and blocks), the same grid the online page sells. With no periods set it is the
  // old single window, exactly as before.
  const bookDate = bookingsDate || venueYmd;
  const slotTimes = useMemo(() => serviceSlots(bookingRules ? rules : {}, bookDate),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bookingRules, bookDate]);
  const closedWords = useMemo(() => dayNotice(bookingRules || {}, bookDate), [bookingRules, bookDate]);
  useEffect(() => {
    // a day change can leave the picked time off the new day's grid: take its first slot
    if (time && slotTimes.includes(time)) return;
    if (slotTimes.length) setTime(slotTimes[0]);
    else if (time) setTime(null);
  }, [slotTimes, time]);

  const paceAt = useStore((s) => s.bookingPaceAt);
  const pace = useMemo(() => {
    const map = new Map();
    // 16 Oct 2026 (bookings audit item 14): full for THIS party (the party counts against the cap).
    for (const t of slotTimes) map.set(t, paceAt ? paceAt(t, party) : { load: 0, cap: rules.pacingCap, full: false });
    return map;
  }, [slotTimes, paceAt, bookings, rules.pacingCap, party]);
  const slotFull = time ? !!pace.get(time)?.full : false;

  // ── candidates ──────────────────────────────────────────────────────────────
  const suggest = useStore((s) => s.suggestBookingTables);
  const candidates = useMemo(() => {
    if (!suggest || !time) return [];
    return suggest({ party, time }) || [];
    // bookings / tables / rules are deps because suggest reads them via get()
  }, [suggest, party, time, bookings, tables, bookingRules, refresh]);
  useEffect(() => { setPick(0); }, [party, time]);
  useEffect(() => { setOverrideBy(null); }, [party, time]);
  const cand = candidates[Math.min(pick, candidates.length - 1)] || null;

  // ── guest search (debounced, async) ─────────────────────────────────────────
  const qRef = useRef('');
  useEffect(() => {
    qRef.current = guestQ;
    if (!guestQ || guestQ.length < 3) { setResults([]); return; }
    const t = setTimeout(async () => {
      const fn = useStore.getState().searchCustomersLive;
      const rows = typeof fn === 'function' ? await fn(guestQ) : [];
      if (qRef.current === guestQ) setResults(Array.isArray(rows) ? rows : []);
    }, 250);
    return () => clearTimeout(t);
  }, [guestQ]);

  // ── confirm ─────────────────────────────────────────────────────────────────
  const canConfirm = !!cand && !!time && (guest || walkIn) && !saving && (!slotFull || overrideBy);
  const confirm = async () => {
    if (!canConfirm) return;
    setSaving(true); setErr(''); setTaken(null);
    const createBooking = useStore.getState().createBooking;
    const res = createBooking ? await createBooking({
      covers: party,
      date: bookingsDate || venueYmd,
      time,
      tables: cand.set,
      primaryTableId: cand.set[0],
      customerId: guest?.id || null,
      customer: guest ? { name: guest.name, phone: guest.phone } : null,
      note,
      source: 'host',
      pacingOverrideBy: overrideBy,
    }) : { ok: false, error: 'Bookings store not wired' };
    setSaving(false);
    if (res.ok) {
      setGuest(null); setGuestQ(''); setNote(''); setWalkIn(false); setOverrideBy(null);
      onBooked?.(res.booking?.id);
      return;
    }
    if (res.error === 'table_taken' && res.tableId) {
      const lbl = tables.find((t) => t.id === res.tableId)?.label || res.tableId;
      setTaken(lbl);
      setPick(0);
      setRefresh((r) => r + 1); // re-run suggestions against the fresh diary
    } else {
      // 16 Oct 2026: every other refusal in words (a table off the floor plan, and so on).
      setErr(res.message || res.error || 'Could not save the booking');
      if (res.error === 'unknown_table') { setPick(0); setRefresh((r) => r + 1); }
    }
  };

  const approver = () => useStore.getState().staff?.name || 'Manager';
  const col = { display: 'flex', flexDirection: 'column', minHeight: 0 };

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', gap: 16, padding: 16, overflow: 'auto' }}>
      {askPin && (
        <ManagerPinPrompt title="Manager approval" sub={`${party} covers at ${storedTime(time)} takes the slot over the kitchen's pacing cap.`}
          onCancel={() => setAskPin(false)} onApproved={(name) => { setAskPin(false); setOverrideBy(name); }} />
      )}
      {/* ── column 1: party & time ── */}
      <div style={{ ...col, width: 300, flexShrink: 0 }}>
        <SectionTitle n={1}>Party &amp; time</SectionTitle>
        {/* v5.9.62: the booking's DATE, editable here. Peter, 24 Sep: "in new booking there is
            no way to choose a date if you inputted the wrong date". It is the diary's date, so
            changing it here moves the diary too and the tables offered are that day's. */}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 12 }}>
          <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.06em' }}>Date</span>
          <input type="date" value={bookingsDate || venueYmd} onChange={(e) => { if (e.target.value) setBookingsDate?.(e.target.value); }}
            aria-label="Booking date"
            style={{ fontSize: 13, fontWeight: 700, color: 'var(--t1)', background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 9, padding: '6px 10px', fontFamily: 'inherit' }} />
          {bookingsDate && bookingsDate !== venueYmd && <button className="btn btn-ghost btn-xs" onClick={() => setBookingsDate?.(venueYmd)}>Today</button>}
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 16 }}>
          {COVERS.map((c) => <Chip key={c} active={party === c} onClick={() => setParty(c)}>{c}</Chip>)}
        </div>
        {closedWords && (
          <div style={{ marginBottom: 10, padding: '10px 12px', borderRadius: 10, background: tintBg('var(--orn)', 8), border: `1px solid ${tintBd('var(--orn)')}`, fontSize: 12, color: 'var(--orn)', fontWeight: 700, lineHeight: 1.4 }}>
            {closedWords}
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
          {slotTimes.map((t) => {
            const p = pace.get(t) || { load: 0, full: false };
            const active = time === t;
            return (
              <button key={t} onClick={() => setTime(t)} style={{
                padding: '8px 10px', borderRadius: 10, cursor: 'pointer', textAlign: 'left',
                background: active ? tintBg(p.full ? 'var(--red)' : 'var(--acc)') : 'var(--inset, var(--bg3))',
                border: `1.5px solid ${p.full ? tintBd('var(--red)') : active ? tintBd('var(--acc)') : 'var(--bdr)'}`,
                transition: 'all 140ms cubic-bezier(.2,.8,.3,1)',
              }}>
                <div style={{ fontSize: 13, fontWeight: 700, color: active ? (p.full ? 'var(--red)' : 'var(--acc)') : 'var(--t1)', ...mono }}>{storedTime(t)}</div>
                <div style={{ fontSize: 10, color: p.full ? 'var(--red)' : 'var(--t4)', ...mono }}>
                  {p.full ? `${p.load} cvr, full for ${party}` : `${p.load} cvr booked`}
                </div>
              </button>
            );
          })}
        </div>
        {slotFull && (
          <div style={{ marginTop: 10, padding: '10px 12px', borderRadius: 10, background: tintBg('var(--red)', 8), border: `1px solid ${tintBd('var(--red)')}` }}>
            <div style={{ fontSize: 11, color: 'var(--red)', lineHeight: 1.4, fontWeight: 700 }}>
              This party takes the slot over the kitchen's pacing cap. A manager must approve.
            </div>
            {overrideBy
              ? <div style={{ fontSize: 11, color: 'var(--t2)', marginTop: 6, ...mono }}>Approved by {overrideBy}</div>
              : <button className="btn btn-red btn-sm" onClick={() => (rules.pacingOverrideRequiresPin ? setAskPin(true) : setOverrideBy(approver()))} style={{ marginTop: 8, height: 36 }}>
                  {rules.pacingOverrideRequiresPin ? 'Manager PIN to approve' : 'Approve (manager)'}
                </button>}
          </div>
        )}
        <div style={{ fontSize: 10, color: 'var(--t4)', marginTop: 10, lineHeight: 1.4 }}>
          Slots at the cap stop being sold by the guest widget automatically. Only the host can override.
        </div>
      </div>

      {/* ── column 2: table, auto-optimised ── */}
      <div style={{ ...col, flex: 1, minWidth: 260 }}>
        <SectionTitle n={2}>{activeText('Table: auto-[[optimised]]')}</SectionTitle>
        {taken && (
          <div style={{ marginBottom: 10, padding: '10px 12px', borderRadius: 10, background: tintBg('var(--red)', 10), border: `1px solid ${tintBd('var(--red)')}`, color: 'var(--red)', fontSize: 12, fontWeight: 700 }}>
            {taken} was taken by another device. Here are alternatives.
          </div>
        )}
        {candidates.length === 0 && (
          <div style={{ padding: '18px 14px', borderRadius: 13, border: '1px dashed var(--bdr2)', color: 'var(--t3)', fontSize: 12, lineHeight: 1.5 }}>
            {/* 16 Oct 2026: tables outside a join group are offered on their own now, so an empty
                list means nothing fits, groups or not. Groups only decide which tables may join. */}
            {!time
              ? (slotTimes.length ? 'Pick a time.' : 'No booking times on this day. Pick another date.')
              : (rules.joinGroups || []).length === 0
                ? `No single table fits ${party} at ${storedTime(time)}. Tables only join inside a join group: set them in Back Office, Floor plan.`
                : `No tables fit ${party} at ${storedTime(time)}. Try another time or party size.`}
          </div>
        )}
        {candidates.map((c, i) => {
          const active = i === pick;
          return (
            <button key={c.id || i} onClick={() => setPick(i)} style={{
              textAlign: 'left', borderRadius: 13, padding: '12px 14px', marginBottom: 8, cursor: 'pointer',
              background: active ? tintBg('var(--acc)') : 'var(--bg1)',
              border: `1.5px solid ${active ? tintBd('var(--acc)') : 'var(--bdr)'}`,
              transition: 'all 140ms cubic-bezier(.2,.8,.3,1)',
            }}>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                <span style={{ fontSize: 17, fontWeight: 800, color: active ? 'var(--acc)' : 'var(--t1)', letterSpacing: '-0.01em' }}>{c.label}</span>
                <span style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>{c.section || ''} · seats {c.cap}</span>
                <span style={{ marginLeft: 'auto', fontSize: 10, fontWeight: 700, padding: '3px 9px', borderRadius: 20, background: i === 0 ? tintBg('var(--grn)') : tintBg('var(--t3)'), border: `1px solid ${i === 0 ? tintBd('var(--grn)') : tintBd('var(--t3)')}`, color: i === 0 ? 'var(--grn)' : 'var(--t3)' }}>
                  {i === 0 ? 'Best fit' : 'Alternative'}
                </span>
              </div>
              <div style={{ marginTop: 8 }}>
                {(c.reasons || []).map((r, j) => (
                  <div key={j} style={{ fontSize: 11, color: 'var(--t2)', lineHeight: 1.45 }}>
                    <span style={{ color: 'var(--t4)' }}>·</span> {r}
                  </div>
                ))}
              </div>
            </button>
          );
        })}
        <div style={{ marginTop: 4, padding: '12px 14px', borderRadius: 13, background: tintBg('var(--blu)', 8), border: `1px solid ${tintBd('var(--blu)', 22)}`, fontSize: 11, color: 'var(--t2)', lineHeight: 1.5 }}>
          <span style={{ color: 'var(--blu)', fontWeight: 700 }}>Why combinations?</span> Two 2-tops joined beat burning a 6-top on a small party. The limits (turn times, wasted-seat tolerance, max join, pacing) live in Rules and apply immediately.
        </div>
      </div>

      {/* ── column 3: guest & payment ── */}
      <div style={{ ...col, width: 340, flexShrink: 0 }}>
        <SectionTitle n={3}>Guest &amp; payment</SectionTitle>
        {guest ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 11, background: tintBg('var(--acc)'), border: `1px solid ${tintBd('var(--acc)')}`, marginBottom: 10 }}>
            <div style={{ width: 32, height: 32, borderRadius: 999, display: 'grid', placeItems: 'center', background: tintBg('var(--uv)'), color: 'var(--uv)', fontSize: 12, fontWeight: 800 }}>{initialsOf(guest.name)}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 700 }}>{guest.name || 'Guest'}</div>
              <div style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>{showPhone(guest.phone || '')}</div>
              <GuestTags customerId={guest.id} compact />
            </div>
            <button onClick={() => setGuest(null)} style={{ background: 'none', border: 'none', color: 'var(--t3)', cursor: 'pointer', fontSize: 15 }}>✕</button>
          </div>
        ) : (
          <>
            <input
              className="input"
              placeholder="Search name or mobile…"
              value={guestQ}
              onChange={(e) => setGuestQ(e.target.value)}
              style={{ width: '100%', height: 42, boxSizing: 'border-box', marginBottom: 8 }}
            />
            {results.map((c) => (
              <button key={c.id || c.phone} onClick={() => { setGuest(c); setResults([]); setWalkIn(false); }} style={{
                textAlign: 'left', display: 'flex', alignItems: 'center', gap: 10, padding: '9px 12px', marginBottom: 6,
                borderRadius: 11, border: '1px solid var(--bdr)', background: 'var(--bg1)', cursor: 'pointer',
              }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--t1)' }}>{c.name || 'Unnamed'}</div>
                  <div style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>
                    {showPhone(c.phone) || 'no phone'}{Number.isFinite(c.visits) ? ` · ${c.visits} visits` : ''}
                  </div>
                </div>
                {Number(c.no_shows) > 0 && (
                  <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--red)', background: tintBg('var(--red)'), border: `1px solid ${tintBd('var(--red)')}`, borderRadius: 20, padding: '2px 8px' }}>
                    {c.no_shows} no-show{c.no_shows > 1 ? 's' : ''}
                  </span>
                )}
              </button>
            ))}
          </>
        )}
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12, color: 'var(--t2)', margin: '2px 0 12px', cursor: 'pointer' }}>
          <input type="checkbox" checked={walkIn} onChange={(e) => { setWalkIn(e.target.checked); if (e.target.checked) setGuest(null); }} />
          Walk-in / no guest attached
        </label>

        {/* This used to be three selectable payment buttons with "Card held, no
            charge" PRESELECTED, none of which did anything: the choice was never
            sent to createBooking and the stand cannot take card details. That is
            why a phone booking looked like it had a card on file (Peter, 25 Aug).
            Card holds are real, but only through the online widget. */}
        <div style={{ padding: '10px 12px', borderRadius: 12, border: '1px dashed var(--bdr2)', marginBottom: 12 }}>
          <div style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--t2)' }}>No card is taken here</div>
          <div style={{ fontSize: 10.5, color: 'var(--t3)', marginTop: 3, lineHeight: 1.5 }}>
            Card holds are taken when a guest books online and card capture is switched on in Rules.
            For a phone booking that needs a deposit, prepay or card hold, open the booking after Confirm and press Text a pay link.
          </div>
        </div>

        <input className="input" placeholder="Note: occasion, allergies, requests…" value={note} onChange={(e) => setNote(e.target.value)} style={{ width: '100%', height: 40, boxSizing: 'border-box', marginBottom: 12 }} />

        {/* summary */}
        <div style={{ background: 'var(--bg3)', borderRadius: 12, padding: '12px 14px', marginBottom: 10 }}>
          <div style={{ fontSize: 13, fontWeight: 800, ...mono }}>
            {party} cvr · {storedTime(time) || 'no time'} · {cand ? cand.label : 'no table'}
          </div>
          <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 3, ...mono }}>
            {time ? `turn ${turnFor(party, rules.turnBands)} min · clear ${storedTime(toHM(toMin(time) + turnFor(party, rules.turnBands)))}` : ''}
          </div>
          <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 3 }}>{guest ? guest.name : walkIn ? 'Walk-in, no guest' : 'No guest attached yet'}</div>
        </div>

        {err && <div style={{ fontSize: 11, color: 'var(--red)', marginBottom: 8 }}>{err}</div>}
        <button
          onClick={confirm}
          disabled={!canConfirm}
          className={canConfirm ? 'btn btn-acc' : 'btn'}
          style={{
            height: 48, width: '100%', fontWeight: 800, fontSize: 14, borderRadius: 12,
            ...(canConfirm ? {} : { background: tintBg('var(--t1)', 6), color: 'var(--t4)', cursor: 'not-allowed', border: '1px solid var(--bdr)' }),
          }}
        >
          {saving ? 'Saving…' : 'Confirm booking'}
        </button>
        <div style={{ fontSize: 10, color: 'var(--t4)', marginTop: 8, lineHeight: 1.4 }}>
          Confirm writes the guest to the CRM, holds the table on the diary and notifies the POS. Nothing is charged.
        </div>
      </div>
    </div>
  );
}
