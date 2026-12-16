import { useCompact } from '../lib/useCompact';
import { useState, useEffect, useRef } from 'react';
import { supabase } from '../lib/supabase';
import { useStore } from '../store';
import { toMin } from '../lib/bookings/optimiser.js';
import { bookingCreditFor } from '../lib/bookings/bookingCredit';
import { buildScheduleCtx } from '../lib/locationTime';
import { resolveServiceCharge } from '../lib/serviceCharge';
import { computeCheckTotals } from '../lib/payments/checkTotals';
import CheckSelectorModal from '../components/CheckSelectorModal';
import CustomerModal from '../components/CustomerModal';
import { readCustomerByPhone } from '../../supabase/functions/_shared/customerPhoneRead.js';
import { activePhoneRegion } from '../lib/customerLookup';
import { money, currencySymbol } from '../lib/currency';
import { OTHER_SECTION, orphanSectionTables, tablesForSectionView, effectiveSectionView } from '../lib/sectionPlan';
import { withoutRecordNotes } from '../lib/orderCustomerNotes';
import { Icon } from '../components/ServOSIcons';
import { activeCountry } from '../lib/regionPack';   // 5.12.57: phone example follows the venue
import { openChecksOf, floorStatus, checksToPick } from '../lib/tableChecks';   // 24 Nov 2026: more than one check on a table
import { displayOrder, lineShow } from '../lib/combo.js';   // 5.12.123: a Combo's picks show under it, never as 0.00 lines

const STATUS = {
  available: { color:'#22c55e', bg:'rgba(34,197,94,.12)',  border:'rgba(34,197,94,.35)', label:'Available' },
  open:      { color:'#3b82f6', bg:'rgba(59,130,246,.12)', border:'rgba(59,130,246,.35)', label:'Open'      },
  seated:    { color:'#60a5fa', bg:'rgba(96,165,250,.10)', border:'rgba(96,165,250,.3)',  label:'Seated'    },
  occupied:  { color:'#e8a020', bg:'rgba(232,160,32,.14)', border:'rgba(232,160,32,.4)',  label:'Occupied'  },
  reserved:  { color:'#a855f7', bg:'rgba(168,85,247,.12)', border:'rgba(168,85,247,.35)', label:'Reserved'  },
  // A member table of a seated join. Carries the party's amber so it never reads
  // as free, but keeps its own label so staff know the bill lives elsewhere.
  joined:    { color:'#e8a020', bg:'rgba(232,160,32,.10)', border:'rgba(232,160,32,.3)',  label:'Joined'    },
};
import { showPhone } from '../lib/regionPack';   // 5.12.212: (801) 555-1234 at a US venue
import { activeText, activeUsWords } from '../lib/venueWords.js';   // 5.12.313: UK and US words
import { storedTime } from '../lib/venueDates.js';   // 5.12.313: the venue's way

function mins(ts) {
  if (!ts) return 0;
  const t = ts instanceof Date ? ts.getTime() : typeof ts === 'string' ? new Date(ts).getTime() : ts;
  return Math.floor((Date.now() - t) / 60000);
}
function fmt(ts) {
  const m = mins(ts);
  if (m < 0) return '0m';
  if (m < 60) return `${m}m`;
  return `${Math.floor(m/60)}h ${m%60}m`;
}

// ─── Seat Guests Modal ────────────────────────────────────────────────────────
function SeatModal({ table, onConfirm, onCancel }) {
  const { staff } = useStore();
  const [covers, setCovers]   = useState(Math.min(2, table.maxCovers));
  const [server, setServer]   = useState(staff?.name || '');
  const [note, setNote]       = useState('');
  return (
    <div className="modal-back">
      <div style={{ background:'var(--bg2)', border:'1px solid var(--bdr2)', borderRadius:20, width:'100%', maxWidth:380, padding:24, boxShadow:'var(--sh3)' }}>
        <div style={{ fontSize:17, fontWeight:700, marginBottom:4, color:'var(--t1)' }}>Seat guests · {table.label}</div>
        <div style={{ fontSize:12, color:'var(--t3)', marginBottom:20 }}>{table.maxCovers} cover max · {table.section} section</div>

        <div style={{ marginBottom:14 }}>
          <label style={L}>Covers</label>
          <div style={{ display:'flex', alignItems:'center', gap:12 }}>
            <button onClick={()=>setCovers(c=>Math.max(1,c-1))} style={QB}>−</button>
            <span style={{ fontSize:22, fontWeight:700, minWidth:36, textAlign:'center', color:'var(--t1)' }}>{covers}</span>
            <button onClick={()=>setCovers(c=>Math.min(table.maxCovers,c+1))} style={QB}>+</button>
            <span style={{ fontSize:12, color:'var(--t3)', marginLeft:4 }}>of {table.maxCovers} max</span>
          </div>
        </div>

        <div style={{ marginBottom:14 }}>
          <label style={L}>Server</label>
          <input className="input" value={server} onChange={e=>setServer(e.target.value)} placeholder="Server name"/>
        </div>

        <div style={{ marginBottom:22 }}>
          <label style={L}>Table note <span style={{fontWeight:400,fontSize:10,color:'var(--t4)'}}>(optional)</span></label>
          <input className="input" value={note} onChange={e=>setNote(e.target.value)} placeholder="Birthday, allergy, VIP…"/>
        </div>

        <div style={{ display:'flex', gap:8 }}>
          <button className="btn btn-ghost" style={{ flex:1 }} onClick={onCancel}>Cancel</button>
          <button className="btn btn-acc" style={{ flex:2, height:46 }}
            onClick={()=>onConfirm({ covers, server:server||staff?.name||'Staff', note })}>
            Seat & open order →
          </button>
        </div>
      </div>
    </div>
  );
}
const L = { display:'block', fontSize:11, fontWeight:700, color:'var(--t2)', textTransform:'uppercase', letterSpacing:'.06em', marginBottom:8 };
const QB = { width:34, height:34, borderRadius:8, border:'1px solid var(--bdr2)', background:'var(--bg3)', color:'var(--t1)', fontSize:20, cursor:'pointer', fontFamily:'inherit', display:'flex', alignItems:'center', justifyContent:'center' };

// ─── Reservation Modal ────────────────────────────────────────────────────────
const TIME_SLOTS = [];
for (let h=11; h<=23; h++) {
  for (let m=0; m<60; m+=15) {
    const hh = h.toString().padStart(2,'0');
    const mm = m.toString().padStart(2,'0');
    TIME_SLOTS.push(`${hh}:${mm}`);
  }
}

function ReservationModal({ table, existing, onConfirm, onCancel }) {
  // v5.5.10: customer search + allergen auto-populate. When the operator types a
  // name or phone, the modal searches the customer DB live and shows matches.
  // Selecting a match fills name + phone AND prepends an allergen line to notes
  // (e.g. "⚠ ALLERGENS: dairy, nuts") so the kitchen sees it on the reservation
  // ticket. Same pattern as CustomerModal's search dropdown.
  const { searchCustomers, searchCustomersLive } = useStore();
  const venueTz = useStore(s => s.locationConfig?.timezone);
  // v5.7.24 — the default slot and date come off the VENUE clock (project
  // invariant): a till on the wrong OS timezone was suggesting the wrong
  // time and, around midnight, the wrong day.
  const ctx = buildScheduleCtx(venueTz);
  const nearestSlot = TIME_SLOTS.find(t => {
    const [h,m] = t.split(':').map(Number);
    return h * 60 + m >= ctx.nowMinutes + 15;
  }) || TIME_SLOTS[TIME_SLOTS.length - 1];

  const [name,      setName]     = useState(existing?.name      || '');
  const [phone,     setPhone]    = useState(existing?.phone     || '');
  const [partySize, setParty]    = useState(existing?.partySize || Math.min(2, table.maxCovers));
  const [time,      setTime]     = useState(existing?.time      || nearestSlot);
  const [notes,     setNotes]    = useState(existing?.notes     || '');
  const [date,      setDate]     = useState(existing?.date      || ctx.ymd); // YYYY-MM-DD, venue day
  // v5.5.10: track if a customer was matched from search — passes through to
  // onConfirm so the callsite can skip the upsert+refetch dance (we already
  // have the full record including allergens + opt-in flag).
  const [selectedCustomer, setSelectedCustomer] = useState(existing?.customer || null);
  const [results,  setResults]  = useState([]);
  const [searched, setSearched] = useState(false);

  const ALLERGEN_MARKER = '⚠ ALLERGENS: ';
  const stripAllergenLine = (text) => (text || '')
    .split('\n').filter(l => !l.startsWith(ALLERGEN_MARKER)).join('\n').replace(/^\n+/, '');

  // Live search — mirrors CustomerModal's pattern. Triggers on 3+ chars in
  // either name or phone field. Local cache renders instantly, Supabase live
  // result merges in 250ms later.
  useEffect(() => {
    // Skip search if a customer is already locked in and the displayed values match
    if (selectedCustomer
        && selectedCustomer.name === name
        && (selectedCustomer.phone === phone || selectedCustomer.phone_raw === phone)) {
      setResults([]);
      setSearched(false);
      return;
    }
    const q = phone.length >= 3 ? phone : name.length >= 3 ? name : '';
    if (!q) { setResults([]); setSearched(false); return; }
    setResults(searchCustomers(q));
    setSearched(true);
    const t = setTimeout(async () => {
      try {
        const live = typeof searchCustomersLive === 'function' ? await searchCustomersLive(q) : [];
        if (live && live.length) {
          const seen = new Set();
          const merged = [...live, ...searchCustomers(q)].filter(c => {
            const k = c.phone || c.email || c.id;
            if (seen.has(k)) return false;
            seen.add(k);
            return true;
          }).slice(0, 6);
          setResults(merged);
        }
      } catch (e) { void e; }
    }, 250);
    return () => clearTimeout(t);
  }, [name, phone, selectedCustomer, searchCustomers, searchCustomersLive]);

  const selectCustomer = (c) => {
    setName(c.name || '');
    setPhone(c.phone_raw || c.phone || '');
    setSelectedCustomer(c);
    setResults([]);
    setSearched(false);
    // v5.5.10: prepend allergen line to notes. Strip any old auto-line first
    // so changing customer doesn't accumulate stale allergen entries.
    if (Array.isArray(c.allergens) && c.allergens.length > 0) {
      const allergenLine = ALLERGEN_MARKER + c.allergens.join(', ');
      const cleaned = stripAllergenLine(notes);
      setNotes(cleaned ? allergenLine + '\n\n' + cleaned : allergenLine);
    } else {
      // Clear any previous auto-allergen line if the new customer has none
      const cleaned = stripAllergenLine(notes);
      if (cleaned !== notes) setNotes(cleaned);
    }
  };

  const handleNameChange = (v) => {
    setName(v);
    if (selectedCustomer && selectedCustomer.name !== v) setSelectedCustomer(null);
  };
  const handlePhoneChange = (v) => {
    setPhone(v);
    if (selectedCustomer && selectedCustomer.phone_raw !== v && selectedCustomer.phone !== v) setSelectedCustomer(null);
  };

  const canSave = name.trim().length > 0;

  return (
    <div className="modal-back" onClick={e=>e.target===e.currentTarget&&onCancel()}>
      <div style={{ background:'var(--bg2)', border:'1px solid var(--bdr2)', borderRadius:22, width:'100%', maxWidth:400, maxHeight:'88vh', overflow:'auto', boxShadow:'var(--sh3)' }}>
        {/* Header */}
        <div style={{ padding:'16px 20px 12px', borderBottom:'1px solid var(--bdr)', display:'flex', alignItems:'center', justifyContent:'space-between' }}>
          <div>
            <div style={{ fontSize:16, fontWeight:800, color:'var(--t1)' }}>{existing ? 'Edit reservation' : 'New reservation'}</div>
            <div style={{ fontSize:11, color:'var(--t3)', marginTop:2 }}>{table.label} · max {table.maxCovers} covers</div>
          </div>
          <button onClick={onCancel} style={{ background:'none', border:'none', color:'var(--t3)', cursor:'pointer', fontSize:22 }}>×</button>
        </div>

        <div style={{ padding:'16px 20px' }}>
          {/* Guest name */}
          <div style={{ marginBottom:14 }}>
            <label style={L}>Guest name <span style={{ color:'var(--red)', fontWeight:400 }}>*</span></label>
            <input className="input" placeholder="Start typing to find returning guests…" value={name} onChange={e=>handleNameChange(e.target.value)} autoFocus/>
          </div>

          {/* Phone */}
          <div style={{ marginBottom:14 }}>
            <label style={L}>Phone number</label>
            <input className="input" type="tel" placeholder={activeCountry() === 'US' ? '+1 801 555 1234' : '+44 7700 000000'} value={phone} onChange={e=>handlePhoneChange(e.target.value)}/>
          </div>

          {/* v5.5.10: customer search results */}
          {results.length > 0 && (
            <div style={{ marginBottom: 14, background: 'var(--bg3)', borderRadius: 10, border: '1px solid var(--bdr2)', overflow: 'hidden' }}>
              <div style={{ padding: '8px 12px', fontSize: 11, fontWeight: 700, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.06em', borderBottom: '1px solid var(--bdr)' }}>
                Returning guests
              </div>
              {results.map(c => (
                <div key={c.id || c.phone} onClick={() => selectCustomer(c)} style={{
                  padding: '10px 14px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: 12,
                  borderBottom: '1px solid var(--bdr)', transition: 'background .1s',
                }}
                onMouseEnter={e => e.currentTarget.style.background = 'var(--bg4)'}
                onMouseLeave={e => e.currentTarget.style.background = 'transparent'}>
                  <div style={{ width: 32, height: 32, borderRadius: '50%', background: 'var(--acc-d)', border: '1px solid var(--acc-b)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700, color: 'var(--acc)', flexShrink: 0 }}>
                    {(c.name || '?').split(' ').map(n => n[0]).join('').slice(0,2)}
                  </div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--t1)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{c.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 1, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                      {showPhone(c.phone_raw || c.phone)}
                      {Array.isArray(c.allergens) && c.allergens.length > 0 && (
                        <span style={{ marginLeft: 6, color:'#e8a020' }}>· <Icon name="warn" size={11} style={{ display:'inline-block', verticalAlign:'-2px', marginRight:4 }} />{c.allergens.join(', ')}</span>
                      )}
                    </div>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--acc)', fontWeight: 600 }}>Select →</div>
                </div>
              ))}
            </div>
          )}
          {searched && results.length === 0 && (
            <div style={{ marginBottom: 12, fontSize: 12, color: 'var(--t3)', padding: '4px 0' }}>
              No matching guest — booking as a new customer
            </div>
          )}
          {selectedCustomer && (
            <div style={{ marginBottom: 14, padding: '8px 12px', background: 'rgba(34,197,94,.10)', border: '1px solid rgba(34,197,94,.35)', borderRadius: 10, display:'flex', alignItems:'center', justifyContent:'space-between', gap: 8 }}>
              <div style={{ fontSize: 12, color: '#22c55e', fontWeight: 600 }}>
                ✓ {selectedCustomer.name} — returning guest
                {Array.isArray(selectedCustomer.allergens) && selectedCustomer.allergens.length > 0 && (
                  <span style={{ marginLeft: 4, color:'#e8a020', fontWeight: 500 }}> · allergens added to notes</span>
                )}
              </div>
              <button onClick={()=>{ setSelectedCustomer(null); setNotes(stripAllergenLine(notes)); }}
                style={{ background:'none', border:0, color:'var(--t3)', fontSize:11, cursor:'pointer' }}>Clear</button>
            </div>
          )}

          {/* Date + time row */}
          <div style={{ display:'flex', gap:10, marginBottom:14 }}>
            <div style={{ flex:1.2 }}>
              <label style={L}>Date</label>
              <input className="input" type="date" value={date} onChange={e=>setDate(e.target.value)}/>
            </div>
            <div style={{ flex:1 }}>
              <label style={L}>Time</label>
              <select value={time} onChange={e=>setTime(e.target.value)} style={{ width:'100%', background:'var(--bg3)', border:'1.5px solid var(--bdr2)', borderRadius:11, padding:'0 12px', height:42, fontSize:13, color:'var(--t1)', fontFamily:'inherit', outline:'none', cursor:'pointer' }}>
                {/* v5.6.27: a booking edited here may sit off the 15-min grid — keep its time selectable */}
                {time && !TIME_SLOTS.includes(time) && <option value={time}>{storedTime(time)}</option>}
                {TIME_SLOTS.map(t=><option key={t} value={t}>{storedTime(t)}</option>)}
              </select>
            </div>
          </div>

          {/* Party size */}
          <div style={{ marginBottom:14 }}>
            <label style={L}>Party size</label>
            <div style={{ display:'flex', alignItems:'center', gap:12 }}>
              <button onClick={()=>setParty(p=>Math.max(1,p-1))} style={QB}>−</button>
              <span style={{ fontSize:22, fontWeight:800, minWidth:36, textAlign:'center', color:'var(--t1)' }}>{partySize}</span>
              <button onClick={()=>setParty(p=>Math.min(table.maxCovers,p+1))} style={QB}>+</button>
              {partySize > table.maxCovers && (
                <span style={{ fontSize:11, color:'var(--red)', fontWeight:600 }}>Exceeds table max ({table.maxCovers})</span>
              )}
            </div>
          </div>

          {/* Notes */}
          <div style={{ marginBottom:20 }}>
            <label style={L}>Notes <span style={{ fontWeight:400, color:'var(--t4)', textTransform:'none', letterSpacing:0 }}>optional</span></label>
            <textarea value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Birthday, dietary requirements, VIP, high chair needed…" rows={3}
              style={{ width:'100%', background:'var(--bg3)', border:'1.5px solid var(--bdr2)', borderRadius:11, padding:'10px 12px', color:'var(--t1)', fontSize:13, fontFamily:'inherit', resize:'none', outline:'none', lineHeight:1.5, display:'block', transition:'border-color .15s' }}
              onFocus={e=>e.target.style.borderColor='var(--acc-b)'}
              onBlur={e=>e.target.style.borderColor='var(--bdr2)'}/>
          </div>

          {/* Actions */}
          <div style={{ display:'flex', gap:8 }}>
            <button className="btn btn-ghost" style={{ flex:1 }} onClick={onCancel}>Cancel</button>
            <button className="btn btn-acc" style={{ flex:2, height:46 }} disabled={!canSave}
              onClick={()=>onConfirm({ name:name.trim(), phone, partySize, time, date, notes, customer: selectedCustomer })}>
              {existing ? 'Update reservation' : 'Confirm reservation'} →
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Table Node ───────────────────────────────────────────────────────────────
function TableNode({ table, onClick }) {
  const { tables, upcomingBookingForTable, joinedPartyForTable } = useStore();
  const session = table.session;
  // Member of a seated join: the party's check is on the primary table.
  const joined = !session ? joinedPartyForTable?.(table.id) : null;
  // v5.6.27: "reserved" is DISPLAY-DERIVED from the Table Bookings module —
  // the next live booking claiming this table today (upcomingBookingForTable).
  // table.reservation / persisted status 'reserved' are dead.
  const bk = !session ? upcomingBookingForTable?.(table.id) : null;
  // Derive display status: seated = session exists but no items yet
  const displayStatus = (table.status === 'occupied' && session && session.items?.filter(i=>!i.voided).length === 0)
    ? 'seated'
    : joined ? 'joined'
    : bk ? 'reserved'
    : (table.status === 'reserved' && !session) ? 'available'  // stale persisted status, no live booking
    : table.status;
  // 24 Nov 2026 (lib/tableChecks.js rule 3): the first check is closed but another is still open.
  // The table is not free, whatever a booking or its own status says.
  const otherChecks = openChecksOf(tables, table.id);
  const heldByChecks = !session && otherChecks.length > 0;
  const shownStatus = heldByChecks ? 'occupied' : displayStatus;
  const sm = STATUS[shownStatus] || STATUS.available;
  const timeSeated = session?.seatedAt ? fmt(session.seatedAt) : null;
  const isRound = table.shape === 'rd';
  const checkCount = otherChecks.length + (session ? 1 : 0);

  return (
    <div onClick={onClick} style={{
      position:'absolute',
      left: table.x, top: table.y, width: table.w, height: table.h,
      borderRadius: isRound ? '50%' : 12,
      background: sm.bg,
      border: `2px solid ${sm.border}`,
      cursor: 'pointer',
      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
      padding: 6, textAlign: 'center',
      transition: 'all .15s',
      userSelect: 'none',
    }}>
      {/* Table label */}
      <div style={{ fontSize: table.w > 80 ? 13 : 11, fontWeight: 800, color: sm.color, lineHeight:1.2 }}>
        {table.label}
      </div>

      {/* Status / session info */}
      {shownStatus === 'available' && (
        <div style={{ fontSize:9, color:sm.color, marginTop:2, fontWeight:600 }}>
          {table.maxCovers} covers
        </div>
      )}

      {heldByChecks && (
        <div style={{ fontSize:9, color:sm.color, marginTop:2, fontWeight:600 }}>
          {otherChecks.length === 1 ? otherChecks[0].label : `${otherChecks.length} checks`} open
        </div>
      )}

      {displayStatus === 'seated' && session && (
        <div style={{ fontSize:9, color:sm.color, marginTop:2, fontWeight:600 }}>
          {session.covers} cvr · seated
        </div>
      )}

      {!heldByChecks && displayStatus === 'joined' && joined && (
        <div style={{ fontSize:9, color:sm.color, marginTop:2, fontWeight:600, lineHeight:1.25 }}>
          {joined.primaryLabel ? `${activeUsWords() ? 'Check is on' : 'Bill on'} ${joined.primaryLabel}` : 'Joined party'}
        </div>
      )}

      {(table.status === 'open' || (table.status === 'occupied' && displayStatus !== 'seated')) && session && (
        <>
          <div style={{ fontSize:9, color:'var(--t2)', marginTop:2, lineHeight:1.3 }}>
            {session.covers} cvr · {session.server?.split(' ')[0]}
          </div>
          {timeSeated && (
            <div style={{ fontSize:9, color:'var(--t3)', marginTop:1 }}>{timeSeated}</div>
          )}
          {session.subtotal > 0 && (
            <div style={{ fontSize:10, fontWeight:700, color:sm.color, marginTop:2, fontFamily:'DM Mono,monospace' }}>
              {currencySymbol()}{session.subtotal.toFixed(0)}
            </div>
          )}
        </>
      )}

      {bk && !session && !heldByChecks && (
        <>
          <div style={{ fontSize:9, color:sm.color, marginTop:2, lineHeight:1.3, fontWeight:600 }}>
            {storedTime(bk.startTime)}
          </div>
          <div style={{ fontSize:9, color:'var(--t3)', marginTop:1 }}>
            {(bk.customer?.name || 'Guest').split(' ')[0]}
          </div>
          {/* 10 Sep 2026: the table is HELD while an online guest pays, but it
              is not a booking yet. Without this it read as a normal reservation. */}
          {bk.status === 'pending_payment' && (
            <div style={{ fontSize:9, color:'var(--orn)', marginTop:1, fontWeight:800, lineHeight:1.2 }}>
              Awaiting payment
            </div>
          )}
        </>
      )}

      {/* Status dot */}
      <div style={{ width:6, height:6, borderRadius:'50%', background:sm.color, position:'absolute', top:5, right:5 }}/>
      {/* Split checks badge */}
      {checkCount > 1 && (
        <div style={{ position:'absolute', top:4, left:5, fontSize:9, fontWeight:800, padding:'1px 5px', borderRadius:8, background:'var(--acc)', color:'#0b0c10', lineHeight:1.4 }}>
          {checkCount} checks
        </div>
      )}
      {/* v5.9.4: deleted from the floor plan in Back Office while this order was open. Kept so the
          order can be finished; it goes once the order is closed or moved. */}
      {table.planRemoved && (
        <div style={{ position:'absolute', bottom:4, left:5, fontSize:8, fontWeight:800, padding:'1px 5px', borderRadius:8, background:'var(--red-b, rgba(220,40,40,.2))', color:'var(--red)', lineHeight:1.4, textTransform:'uppercase' }}>
          Removed
        </div>
      )}
    </div>
  );
}

// ─── Main Tables Surface ─────────────────────────────────────────────────────
export default function TablesSurface() {
  const compact = useCompact();
  const { tables, seatTable, openTableInPOS, startNewCheck, clearTable, setReservation, setSurface, showToast, staff, locationSections, deviceConfig, setSessionCustomer,
    // v5.6.27: Table Bookings seams — "reserved" is derived from live bookings
    bookings, upcomingBookingForTable, seatBooking, cancelBooking, packages } = useStore();
  const [selected, setSelected]   = useState(null);
  const [showSeat, setShowSeat]   = useState(false);
  const [showReservation, setShowReservation] = useState(false);
  // v5.6.27: booking being edited via ReservationModal (distinct from the
  // new-reservation path — edit patches the booking, never setReservation)
  const [editBooking, setEditBooking] = useState(null);
  const [showCheckSelector, setShowCheckSelector] = useState(false);
  // v4.4.9: guest attach UI for seated tables. Opens CustomerModal which lets staff
  // search by phone (exact) or name (loose match) via searchCustomersLive in store.
  const [showCustomer, setShowCustomer] = useState(false);
  const [checkSelectorTable, setCheckSelectorTable] = useState(null);
  // Auto-filter to assigned section from device profile (e.g. bar terminal shows bar section by default)
  const [section, setSection] = useState(deviceConfig?.assignedSection || 'all');
  const [view, setView]           = useState('floor');  // floor | mine | all
  const [, setTick] = useState(0);
  // v4.6.57: zoom + auto-fit
  const _viewportRef = useRef(null);
  const [zoom, setZoom] = useState(1);          // current zoom (0.4-1.6)
  const [autoFit, setAutoFit] = useState(true); // when true, zoom auto-recomputes on viewport resize
  const [vp, setVp] = useState({ w: 0, h: 0 }); // viewport size
  useEffect(() => {
    if (!_viewportRef.current) return;
    const el = _viewportRef.current;
    const update = () => setVp({ w: el.clientWidth, h: el.clientHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Re-render every 30s so urgency colours stay live AND the time-derived
  // booking "reserved" display flips as bookings enter/leave their 3h
  // lookahead window (v5.6.27 — finer than the 60s minimum needed).
  useEffect(() => {
    const id = setInterval(() => setTick(t => t+1), 30000);
    return () => clearInterval(id);
  }, []);

  const selectedTable = tables.find(t => t.id === selected);
  // v5.6.27: the next live booking claiming the selected table (display-derived;
  // only meaningful while the table has no session)
  const selectedBk = selectedTable && !selectedTable.session
    ? upcomingBookingForTable?.(selectedTable.id) : null;
  // 24 Nov 2026: the selected table's first check is closed but another check is still open on
  // it (lib/tableChecks.js rule 3). It is not free: no Seat, no Reserve, its checks instead.
  const heldChecks = selectedTable && !selectedTable.session ? openChecksOf(tables, selectedTable.id) : [];

  // v4.6.56: filter hidden sections from the tab list. Hidden flag set in Back Office.
  // Sections (lib/sectionPlan.js): a table whose section is not in the list (removed, renamed id,
  // or none) is never hidden: it shows under All and under its own Other chip. A device profile's
  // assigned section that no longer exists shows All, never an empty floor.
  const visibleSections = (locationSections || []).filter(s => !s.hidden);
  const orphanCount = orphanSectionTables(tables, locationSections).length;
  const sections = [
    { id:'all', label:'All' },
    ...visibleSections,
    ...(orphanCount ? [{ id: OTHER_SECTION, label: 'Other' }] : []),
  ];
  const sectionView = effectiveSectionView(section, locationSections, tables);

  // v5.6.27: reserved = tables claimed by an upcoming live booking (no session),
  // never the dead persisted status. Booked tables leave the available count so
  // the legend buckets stay mutually exclusive.
  const reservedIds = new Set(
    tables.filter(t => !t.parentId && !t.session && upcomingBookingForTable?.(t.id) && openChecksOf(tables, t.id).length === 0).map(t => t.id)
  );
  const counts = {
    // stale persisted 'reserved' (no session, no live booking) reads as available
    available: tables.filter(t=>(t.status==='available' || (t.status==='reserved' && !t.session)) && !reservedIds.has(t.id) && floorStatus(t, tables)!=='occupied').length,
    open:      tables.filter(t=>t.status==='open').length,
    occupied:  tables.filter(t=>floorStatus(t, tables)==='occupied').length,
    reserved:  reservedIds.size,
  };

  // Helper — open a table, showing check selector if it has splits
  const openTable = (table) => {
    // 24 Nov 2026: the checks staff can pick (lib/tableChecks.js checksToPick). One check opens
    // straight away, even when it is not the table's first (the first one was paid already).
    const picks = checksToPick(tables, table);
    if (picks.length > 1) {
      setCheckSelectorTable(table);
      setShowCheckSelector(true);
    } else {
      openTableInPOS(picks[0]?.id || table.id);
    }
  };
  // New check (Peter, 24 Nov 2026): the till opens for a separate check on this table. The check
  // is made when staff press Send or Pay, so backing out leaves nothing on the table.
  const newCheck = (table) => {
    if (startNewCheck(table.id)) setSelected(null);
  };

  const handleTableClick = (table) => {
    setSelected(table.id);
  };

  const handleAction = (action) => {
    if (!selectedTable) return;
    switch (action) {
      case 'seat':
        setShowSeat(true);
        break;
      case 'open_pos':
        openTable(selectedTable);
        break;
      case 'close':
        clearTable(selectedTable.id);
        showToast(`${selectedTable.label} cleared`, 'success');
        setSelected(null);
        break;
      case 'reserve':
        setShowReservation(true);
        break;
      case 'cancel_reserve': {
        // v5.6.27: cancel the claiming booking directly (bookings replaced the
        // thin per-table reservation; setReservation(id, null) does the same).
        const bk = upcomingBookingForTable?.(selectedTable.id);
        if (bk) cancelBooking(bk.id, { reason: 'cancelled at the table' });
        showToast(activeText(`Reservation [[cancelled]]`), 'info');
        setSelected(null);
        break;
      }
    }
  };

  // v4.6.56: in 'all' view exclude tables whose section is hidden.
  // Child tables (T1.2) are never rendered on the floor plan.
  const filteredTables = tablesForSectionView(tables, locationSections, sectionView);
  // v4.6.56: per-section auto-fit. When a single section is selected, shift
  // tables to top-left of the canvas (subtract section's min-x/min-y) so the
  // user sees just that section filling the viewport. 'All' view keeps absolute
  // positions so multi-section layouts retain their relative geometry.
  const _tbls = filteredTables.length ? filteredTables : tables;
  const _minX = sectionView === 'all' ? 0 : Math.min(..._tbls.map(t => t.x || 0));
  const _minY = sectionView === 'all' ? 0 : Math.min(..._tbls.map(t => t.y || 0));
  const _offX = sectionView === 'all' ? 0 : Math.max(0, _minX - 20);
  const _offY = sectionView === 'all' ? 0 : Math.max(0, _minY - 40);
  const canvasW = (_tbls.length ? Math.max(..._tbls.map(t => (t.x || 0) + (t.w || 80))) : 0) - _offX + 40;
  const canvasH = (_tbls.length ? Math.max(..._tbls.map(t => (t.y || 0) + (t.h || 64))) : 0) - _offY + 40;
  // v4.6.57: derive fit zoom from viewport + canvas. Cap zoom at 1 (don't enlarge,
  // only shrink). User can override via manual zoom controls (autoFit becomes false).
  const _padding = 32;
  const _fitZoom = (vp.w > 0 && vp.h > 0 && canvasW > 0 && canvasH > 0)
    ? Math.min(1, (vp.w - _padding) / canvasW, (vp.h - _padding) / canvasH)
    : 1;
  const _effectiveZoom = autoFit ? Math.max(0.3, _fitZoom) : zoom;

  return (
    <div style={{ display:'flex', flex:1, overflow:'hidden', background:'var(--bg)' }}>

      {/* ── Floor plan ─────────────────────────────── */}
      <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden' }}>

        {/* Header */}
        <div style={{ padding:'0 18px', borderBottom:'1px solid var(--bdr2)', background:'var(--bg1)', display:'flex', alignItems:'center', gap:0, flexShrink:0 }}>
          {/* View tabs */}
          {[
            { id:'floor', label:'Floor plan' },
            { id:'mine',  label:`My orders${staff?.name?' ('+staff.name+')':''}` },
            { id:'all',   label:'All open orders' },
          ].map(v => (
            <button key={v.id} onClick={()=>setView(v.id)} style={{
              padding:'12px 16px', cursor:'pointer', fontFamily:'inherit', border:'none',
              borderBottom:`2px solid ${view===v.id?'var(--acc)':'transparent'}`,
              background:'transparent', color:view===v.id?'var(--acc)':'var(--t3)',
              fontSize:13, fontWeight:view===v.id?700:500, whiteSpace:'nowrap',
            }}>{v.label}</button>
          ))}

          {/* Status legend + section filter — only on floor view */}
          {view==='floor' && (
            <>
              {/* v5.7.38: at ≤1260px (11" iPad) the legend words hide via .floor-legend-word
                  (globals.css) leaving dot + count, so the row no longer collides with the
                  section chips; title= keeps the meaning on hold/hover. 1280+ unchanged. */}
              <div style={{ display:'flex', gap:10, marginLeft:16 }}>
                {Object.entries(STATUS).map(([s,m])=>(
                  <div key={s} title={m.label} style={{ display:'flex', alignItems:'center', gap:5, fontSize:11, color:'var(--t3)' }}>
                    <div style={{ width:8, height:8, borderRadius:'50%', background:m.color }}/>
                    <span style={{ color:'var(--t2)' }}>{counts[s]}</span> <span className="floor-legend-word">{m.label}</span>
                  </div>
                ))}
              </div>
              {/* v5.7.38: .floor-chips lets the chips wrap at ≤1260px instead of clipping
                  at the pane edge; desktop (1280+) keeps the single nowrap row untouched */}
              <div className="floor-chips" style={{ marginLeft:'auto', display:'flex', gap:4 }}>
                {sections.map(s=>(
                  <button key={s.id} onClick={()=>setSection(s.id)} style={{
                    padding:'4px 12px', borderRadius:20, fontSize:12, fontWeight:600, cursor:'pointer', fontFamily:'inherit',
                    border:`1px solid ${sectionView===s.id?'var(--acc-b)':'var(--bdr)'}`,
                    background:sectionView===s.id?'var(--acc-d)':'transparent',
                    color:sectionView===s.id?'var(--acc)':'var(--t3)',
                  }}>{s.label}</button>
                ))}
              </div>
            </>
          )}
        </div>

        {/* ── Orders list view ─────────────────────────────── */}
        {(view==='mine' || view==='all') && (() => {
          const now = Date.now();
          // 24 Nov 2026: a check whose table's first check is closed has no parent row to sit
          // under, so it gets a row of its own (it was hidden from this list before).
          const parentHasCheck = (t) => !!tables.find(p => p.id === t.parentId)?.session;
          const activeTables = tables.filter(t =>
            (t.status==='open'||t.status==='occupied') && t.session && (!t.parentId || !parentHasCheck(t))
          ).filter(t =>
            view==='all' || t.session.server===staff?.name
          ).sort((a,b) => (b.session.seatedAt||0) - (a.session.seatedAt||0));

          const urgency = (session) => {
            // Use sentAt if order has been sent, else seatedAt
            const lastActivity = session.sentAt ? new Date(session.sentAt).getTime() : (session.seatedAt||now);
            const idleMins = (now - lastActivity) / 60000;
            if (idleMins >= 20) return 'red';
            if (idleMins >= 10) return 'amber';
            return 'green';
          };
          const urgencyStyle = {
            green: { border:'1px solid var(--grn-b)', bg:'var(--bg2)', dot:'var(--grn)' },
            amber: { border:'1px solid var(--acc-b)', bg:'rgba(232,160,32,.06)', dot:'var(--acc)' },
            red:   { border:'1px solid var(--red-b)', bg:'rgba(220,40,40,.06)',  dot:'var(--red)' },
          };

          return (
            <div style={{ flex:1, overflowY:'auto', padding:16 }}>
              {activeTables.length === 0 && (
                <div style={{ textAlign:'center', padding:'60px 0', color:'var(--t3)' }}>
                  <div style={{ fontSize:40, marginBottom:12, opacity:.4 }}>⬚</div>
                  <div style={{ fontSize:14, fontWeight:600, color:'var(--t2)', marginBottom:6 }}>
                    {view==='mine' ? 'No open tables assigned to you' : 'No open tables'}
                  </div>
                </div>
              )}

              {/* Urgency legend */}
              {activeTables.length > 0 && (
                <div style={{ display:'flex', gap:12, marginBottom:14, fontSize:11, color:'var(--t3)' }}>
                  <div style={{ display:'flex', alignItems:'center', gap:5 }}>
                    <div style={{ width:8,height:8,borderRadius:'50%',background:'var(--grn)' }}/>Active
                  </div>
                  <div style={{ display:'flex', alignItems:'center', gap:5 }}>
                    <div style={{ width:8,height:8,borderRadius:'50%',background:'var(--acc)' }}/>10+ mins idle
                  </div>
                  <div style={{ display:'flex', alignItems:'center', gap:5 }}>
                    <div style={{ width:8,height:8,borderRadius:'50%',background:'var(--red)' }}/>20+ mins idle
                  </div>
                </div>
              )}

              <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
                {activeTables.map(table => {
                  const session = table.session;
                  const urg = urgency(session);
                  const us = urgencyStyle[urg];
                  const seatedMins = Math.floor((now - (session.seatedAt||now)) / 60000);
                  const lastActivity = session.sentAt ? new Date(session.sentAt).getTime() : (session.seatedAt||now);
                  const idleMins = Math.floor((now - lastActivity) / 60000);
                  const childChecks = openChecksOf(tables, table.id);
                  const hasChildren = childChecks.length > 0;
                  // Combined total across all checks
                  const allChecks = [table, ...childChecks];
                  const combinedTotal = allChecks.reduce((s,t) => s+(t.session?.subtotal||0), 0);

                  return (
                    <div key={table.id}>
                    <div onClick={()=>openTable(table)} style={{
                      display:'flex', alignItems:'center', gap:16, padding:'14px 18px',
                      borderRadius:hasChildren?'14px 14px 0 0':14, cursor:'pointer', border:us.border, background:us.bg,
                      transition:'all .15s', borderBottom:hasChildren?'none':us.border,
                    }}>
                      {/* Urgency dot */}
                      <div style={{ width:10, height:10, borderRadius:'50%', background:us.dot, flexShrink:0, boxShadow:`0 0 6px ${us.dot}` }}/>

                      {/* Table label */}
                      <div style={{ width:80, flexShrink:0 }}>
                        <div style={{ fontSize:18, fontWeight:800, color:'var(--t1)' }}>{table.label}</div>
                        <div style={{ fontSize:11, color:'var(--t3)', marginTop:1 }}>{table.section}</div>
                      </div>

                      {/* Covers */}
                      <div style={{ width:70, flexShrink:0 }}>
                        <div style={{ fontSize:13, fontWeight:600, color:'var(--t2)' }}><Icon name="seat" size={14} style={{ display:'inline-block', verticalAlign:'-2px', marginRight:4 }} />{session.covers}</div>
                        <div style={{ fontSize:11, color:'var(--t3)' }}>covers</div>
                      </div>

                      {/* Server */}
                      {view==='all' && (
                        <div style={{ width:90, flexShrink:0 }}>
                          <div style={{ fontSize:13, fontWeight:600, color:'var(--t2)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{session.server}</div>
                          <div style={{ fontSize:11, color:'var(--t3)' }}>server</div>
                        </div>
                      )}

                      {/* Time seated */}
                      <div style={{ width:70, flexShrink:0 }}>
                        <div style={{ fontSize:13, fontWeight:600, color:'var(--t2)' }}><Icon name="clock" size={14} style={{ display:'inline-block', verticalAlign:'-2px', marginRight:4 }} />{seatedMins < 60 ? `${seatedMins}m` : `${Math.floor(seatedMins/60)}h${seatedMins%60}m`}</div>
                        <div style={{ fontSize:11, color:'var(--t3)' }}>seated</div>
                      </div>

                      {/* Idle time */}
                      <div style={{ width:80, flexShrink:0 }}>
                        <div style={{ fontSize:13, fontWeight:600, color:urg==='green'?'var(--t2)':urg==='amber'?'var(--acc)':'var(--red)' }}>
                          {idleMins < 1 ? 'Just now' : `${idleMins}m ago`}
                        </div>
                        <div style={{ fontSize:11, color:'var(--t3)' }}>last activity</div>
                      </div>

                      {/* Check total */}
                      <div style={{ marginLeft:'auto', textAlign:'right', flexShrink:0 }}>
                        <div style={{ fontSize:20, fontWeight:800, color:'var(--acc)', fontFamily:'DM Mono,monospace' }}>
                          {money(combinedTotal)}
                        </div>
                        <div style={{ fontSize:11, color:'var(--t3)' }}>
                          {hasChildren ? `${allChecks.length} checks` : `${session.items?.filter(i=>!i.voided).length||0} items`}
                        </div>
                      </div>

                      {/* Arrow */}
                      <div style={{ color:'var(--t4)', fontSize:18, flexShrink:0 }}>›</div>
                    </div>

                    {/* Child check sub-rows */}
                    {hasChildren && childChecks.map((child, ci) => {
                      const childSub = child.session?.subtotal || 0;
                      const childItems = child.session?.items?.filter(i=>!i.voided).length || 0;
                      return (
                        <div key={child.id} onClick={()=>openTableInPOS(child.id)} style={{
                          display:'flex', alignItems:'center', gap:16, padding:'10px 18px',
                          cursor:'pointer', background:us.bg, borderLeft:`3px solid var(--acc)`,
                          border:us.border, borderTop:'none',
                          borderRadius:ci===childChecks.length-1?'0 0 14px 14px':'0',
                          transition:'all .15s',
                        }}>
                          <div style={{ width:10, height:10, borderRadius:'50%', background:'var(--acc)', flexShrink:0 }}/>
                          <div style={{ width:80, flexShrink:0 }}>
                            <div style={{ fontSize:15, fontWeight:700, color:'var(--acc)' }}>{child.label}</div>
                            <div style={{ fontSize:10, color:'var(--t4)' }}>Check {ci+2}</div>
                          </div>
                          <div style={{ fontSize:12, color:'var(--t3)', flex:1 }}>
                            {child.session?.server} · {childItems} items
                          </div>
                          <div style={{ fontSize:16, fontWeight:800, color:'var(--acc)', fontFamily:'DM Mono,monospace' }}>
                            {money(childSub)}
                          </div>
                          <div style={{ color:'var(--t4)', fontSize:16 }}>›</div>
                        </div>
                      );
                    })}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })()}

        {/* ── Floor plan canvas ─────────────────────────────── */}
        {view==='floor' && (
          <div ref={_viewportRef} style={{ flex:1, overflow:'auto', padding:24, position:'relative' }}>
            {/* v4.6.57: zoom controls */}
            <div style={{ position:'sticky', top:0, zIndex:10, display:'flex', gap:6, alignItems:'center', justifyContent:'flex-end', padding:'4px 0', pointerEvents:'none' }}>
              <div style={{ display:'flex', gap:4, alignItems:'center', background:'var(--bg1)', border:'1px solid var(--bdr)', borderRadius:8, padding:'4px 8px', boxShadow:'var(--sh1, 0 1px 3px rgba(0,0,0,.1))', pointerEvents:'auto' }}>
                <button onClick={() => { setAutoFit(false); setZoom(z => Math.max(0.4, +(z - 0.1).toFixed(2))); }} style={{ width:24, height:24, borderRadius:6, border:'none', background:'var(--bg3)', color:'var(--t1)', fontSize:14, fontWeight:700, cursor:'pointer', fontFamily:'inherit' }} title="Zoom out">−</button>
                <span style={{ fontSize:11, color:'var(--t3)', fontFamily:'var(--font-mono)', minWidth:38, textAlign:'center' }}>{Math.round(_effectiveZoom * 100)}%</span>
                <button onClick={() => { setAutoFit(false); setZoom(z => Math.min(1.6, +(z + 0.1).toFixed(2))); }} style={{ width:24, height:24, borderRadius:6, border:'none', background:'var(--bg3)', color:'var(--t1)', fontSize:14, fontWeight:700, cursor:'pointer', fontFamily:'inherit' }} title="Zoom in">+</button>
                <button onClick={() => { setAutoFit(true); setZoom(1); }} style={{ height:24, padding:'0 8px', borderRadius:6, border:'none', background: autoFit ? 'var(--acc-d)' : 'var(--bg3)', color: autoFit ? 'var(--acc)' : 'var(--t2)', fontSize:10, fontWeight:700, cursor:'pointer', fontFamily:'inherit', textTransform:'uppercase', letterSpacing:'.07em' }} title="Auto-fit to viewport">Fit</button>
              </div>
            </div>
          <div style={{ position:'relative', width:canvasW * _effectiveZoom, height:canvasH * _effectiveZoom }}>
          <div style={{ position:'absolute', top:0, left:0, width:canvasW, height:canvasH, transform:`scale(${_effectiveZoom})`, transformOrigin:'top left' }}>
            {/* v4.6.55: Dynamic section labels. Position each label at its section's
                min-x (matches FloorPlanBuilder back-office rendering). Previously
                hardcoded label positions assumed fixed lane widths and broke when
                tables were placed past the Bar lane's hardcoded x=488 boundary. */}
            {(() => {
              const sectionSet = new Set(filteredTables.map(t => t.section).filter(Boolean));
              // The venue's own names (a renamed section shows its new name, never 'Main dining').
              const SECTION_LABELS = Object.fromEntries((locationSections || []).map(s => [s.id, s.label]));
              return [...sectionSet].map(secKey => {
                const secTables = filteredTables.filter(t => t.section === secKey);
                if (!secTables.length) return null;
                const minX = Math.min(...secTables.map(t => t.x || 0));
                const label = SECTION_LABELS[secKey] || secKey;
                return (
                  <div key={secKey} style={{ position:'absolute', top:Math.max(4, 8 - _offY), left:Math.max(8, minX - _offX), fontSize:10, fontWeight:700, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.08em' }}>
                    {label}
                  </div>
                );
              });
            })()}

            {/* v5.6.27: dashed amber join outline around member tables of any
                active multi-table booking — same visual approach as
                bookings/FloorScreen. Active = live booking inside its
                [start−15, start+turn) window, which covers dining/seated too. */}
            {(() => {
              // 16 Oct 2026 review: the venue's clock and date, never the device's (a till in
              // California for a UK venue drew the outline 8 hours off).
              const vctx = buildScheduleCtx(useStore.getState().locationConfig?.timezone);
              const nowMin = vctx.nowMinutes;
              const today = vctx.ymd;
              return (bookings || []).filter(b => {
                if ((b.tables || []).length < 2) return false;
                if (b.date && b.date !== today) return false;
                if (['cancelled', 'no_show', 'departed'].includes(b.status)) return false;
                const s = toMin(b.startTime);
                return nowMin >= s - 15 && nowMin < s + (b.turnMinutes || 90);
              }).map(b => {
                const members = (b.tables || []).map(id => filteredTables.find(t => t.id === id)).filter(Boolean);
                if (members.length < 2) return null;
                const x1 = Math.min(...members.map(t => (t.x || 0) - _offX));
                const y1 = Math.min(...members.map(t => (t.y || 0) - _offY));
                const x2 = Math.max(...members.map(t => (t.x || 0) - _offX + (t.w || 80)));
                const y2 = Math.max(...members.map(t => (t.y || 0) - _offY + (t.h || 64)));
                return (
                  <div key={`join-${b.id}`} style={{
                    position:'absolute', pointerEvents:'none', borderRadius:16,
                    left:x1 - 7, top:y1 - 7, width:x2 - x1 + 14, height:y2 - y1 + 14,
                    border:'1.5px dashed rgba(232,160,32,.55)',
                  }}/>
                );
              });
            })()}

            {filteredTables.map(table=>(
              <div key={table.id}>
                <TableNode table={{ ...table, x: (table.x || 0) - _offX, y: (table.y || 0) - _offY }} onClick={()=>handleTableClick(table)}/>
                {/* Highlight ring when selected */}
                {selected===table.id && (
                  <div style={{
                    position:'absolute', left:(table.x || 0) - _offX - 4, top:(table.y || 0) - _offY - 4, width:table.w+8, height:table.h+8,
                    borderRadius:table.shape==='rd'?'50%':16,
                    border:'2px solid var(--acc)', pointerEvents:'none',
                    boxShadow:'0 0 0 3px rgba(232,160,32,.2)',
                  }}/>
                )}
              </div>
            ))}
          </div>
          </div>
          </div>  /* scroll wrapper */
        )}  {/* end floor view */}
      </div>

      {/* ── Detail panel ───────────────────────────── */}
      <div style={{ width:280, flexShrink:0, background:'var(--bg1)', borderLeft:'1px solid var(--bdr2)', display:'flex', flexDirection:'column', overflow:'hidden' }}>
        {!selectedTable ? (
          <div style={{ flex:1, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', color:'var(--t3)', padding:24, textAlign:'center' }}>
            <div style={{ fontSize:40, marginBottom:12, opacity:.4 }}>⬚</div>
            <div style={{ fontSize:14, fontWeight:600, color:'var(--t2)', marginBottom:6 }}>No table selected</div>
            <div style={{ fontSize:12, lineHeight:1.6 }}>Tap a table on the floor plan to see details and actions</div>
          </div>
        ) : (
          <>
            {/* Table header */}
            <div style={{ padding:'18px 18px 14px', borderBottom:'1px solid var(--bdr)' }}>
              {(() => {
                const session = selectedTable.session;
                // v5.6.27: a live booking claiming a session-less table shows
                // as Reserved regardless of the persisted status
                const sm = heldChecks.length > 0
                  ? STATUS.occupied
                  : (selectedBk && !session)
                  ? STATUS.reserved
                  : (selectedTable.status === 'reserved' && !session)
                  ? STATUS.available   // stale persisted status, no live booking
                  : (STATUS[selectedTable.status] || STATUS.available);
                return (
                  <>
                    <div style={{ display:'flex', alignItems:'center', gap:10, marginBottom:8 }}>
                      <div style={{ width:40, height:40, borderRadius:selectedTable.shape==='rd'?'50%':10, background:sm.bg, border:`2px solid ${sm.border}`, display:'flex', alignItems:'center', justifyContent:'center', fontSize:13, fontWeight:800, color:sm.color }}>{selectedTable.label}</div>
                      <div>
                        <div style={{ fontSize:15, fontWeight:700, color:'var(--t1)' }}>{selectedTable.label}</div>
                        <div style={{ fontSize:11, color:'var(--t3)', marginTop:1 }}>{selectedTable.maxCovers} covers · {selectedTable.section}</div>
                      </div>
                      <span style={{ marginLeft:'auto', fontSize:11, fontWeight:700, padding:'3px 8px', borderRadius:20, background:sm.bg, color:sm.color, border:`1px solid ${sm.border}` }}>{sm.label}</span>
                    </div>

                    {session && (
                      <div style={{ background:'var(--bg3)', borderRadius:10, padding:'10px 12px' }}>
                        <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, marginBottom:4 }}>
                          <span style={{ color:'var(--t3)' }}>Server</span><span style={{ color:'var(--t1)', fontWeight:600 }}>{session.server}</span>
                        </div>
                        <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, marginBottom:4 }}>
                          <span style={{ color:'var(--t3)' }}>Covers</span><span style={{ color:'var(--t1)', fontWeight:600 }}>{session.covers}</span>
                        </div>
                        <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, marginBottom:4 }}>
                          <span style={{ color:'var(--t3)' }}>Time seated</span><span style={{ color:'var(--t1)', fontWeight:600 }}>{fmt(session.seatedAt)}</span>
                        </div>
                        {session.sentAt && <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, marginBottom:4 }}>
                          <span style={{ color:'var(--t3)' }}>Order sent</span><span style={{ color:'var(--t1)', fontWeight:600 }}>{fmt(session.sentAt)} ago</span>
                        </div>}
                        <div style={{ height:1, background:'var(--bdr)', margin:'8px 0' }}/>
                        {(() => {
                          // Compute service charge using device profile config
                          const sub = session.subtotal || 0;
                          let scRate = 0;
                          try {
                            scRate = resolveServiceCharge({
                              deviceConfig,
                              orderType: 'dine-in',
                              covers: session.covers || 1,
                              waived: session.serviceChargeWaived || false,
                            });
                          } catch {}
                          const scAmt = sub * scRate;
                          const totalWithSC = sub + scAmt;
                          // 16 Oct 2026 (bookings audit item 2): booking money is a payment from
                          // seating, shown with the balance only (lib/bookings/bookingCredit.js).
                          // The bill it comes off is the order screen's own figure: the same engine
                          // and inputs as getPOSTotals (discounts, auto discounts, service, added
                          // tax), so the card's To pay matches the order screen and the Pay button.
                          // Only worked out when there is booking money; any failure keeps the old figure.
                          let billTotal = totalWithSC;
                          if (session.booking) {
                            try {
                              const st = useStore.getState();
                              const t = computeCheckTotals({
                                items: session.items || [],
                                checkDiscounts: session.discounts || [],
                                covers: session.covers || 1,
                                serviceChargeWaived: !!session.serviceChargeWaived,
                                orderType: 'dine-in',
                                deviceConfig,
                                discountRules: st.discountRules,
                                timezone: st.locationConfig?.timezone,
                                taxRates: st.taxRates,
                                taxCtx: st.getTaxContext?.(),
                              });
                              if (Number.isFinite(Number(t?.total))) billTotal = Number(t.total);
                            } catch { /* keep the running total with service */ }
                          }
                          const credit = bookingCreditFor(session, billTotal);
                          return (
                            <>
                              <div style={{ display:'flex', justifyContent:'space-between', fontSize:14, fontWeight:700 }}>
                                <span style={{ color:'var(--t2)' }}>Running total</span>
                                <span style={{ color:'var(--acc)', fontFamily:'DM Mono,monospace' }}>{money(sub)}</span>
                              </div>
                              {scAmt > 0 && (
                                <div style={{ display:'flex', justifyContent:'space-between', fontSize:11, color:'var(--t3)', marginTop:3 }}>
                                  <span>inc. service ({deviceConfig?.serviceCharge?.rate ?? 12.5}%)</span>
                                  <span style={{ fontFamily:'DM Mono,monospace' }}>{money(totalWithSC)}</span>
                                </div>
                              )}
                              {credit.hasCredit && (
                                <>
                                  {/* 16 Oct 2026 review: the bill the booking money comes off (discounts and
                                      added tax included), so Total, booking and To pay add up on the card. */}
                                  <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, fontWeight:700, marginTop:5 }}>
                                    <span style={{ color:'var(--t2)' }}>Total</span>
                                    <span style={{ fontFamily:'DM Mono,monospace' }}>{money(billTotal)}</span>
                                  </div>
                                  <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, fontWeight:700, color:'var(--grn)', marginTop:3 }}>
                                    <span>✓ {credit.label}{credit.surplusMinor > 0 && <span style={{ color:'var(--t3)', fontWeight:500 }}> ({money(credit.surplusMinor/100)} stays on the booking)</span>}</span>
                                    <span style={{ fontFamily:'DM Mono,monospace' }}>−{money(credit.appliedMinor/100)}</span>
                                  </div>
                                  <div style={{ display:'flex', justifyContent:'space-between', fontSize:14, fontWeight:800, marginTop:3 }}>
                                    <span style={{ color:'var(--t2)' }}>To pay</span>
                                    <span style={{ color:'var(--acc)', fontFamily:'DM Mono,monospace' }}>{money(credit.balanceMinor/100)}</span>
                                  </div>
                                </>
                              )}
                            </>
                          );
                        })()}
                      </div>
                    )}

                    {heldChecks.length > 0 && (
                      <div style={{ background:'var(--bg3)', borderRadius:10, padding:'10px 12px', fontSize:12, color:'var(--t2)' }}>
                        The first check is closed. Still open: <b>{heldChecks.map(c => c.label).join(', ')}</b>
                      </div>
                    )}

                    {selectedBk && !session && heldChecks.length === 0 && (
                      <div style={{ background:'var(--bg3)', borderRadius:10, padding:'10px 12px' }}>
                        {/* 10 Sep 2026: an online guest is still paying. The table is held,
                            the booking is not confirmed, and nothing has been paid. */}
                        {selectedBk.status === 'pending_payment' && (
                          <div style={{ marginBottom:8, padding:'8px 10px', borderRadius:8, background:'rgba(249,115,22,.1)', border:'1px solid rgba(249,115,22,.35)', color:'var(--orn)', fontSize:15, fontWeight:700, lineHeight:1.35 }}>
                            Awaiting payment
                            <div style={{ fontSize:15, fontWeight:500, marginTop:2 }}>Not paid online, take payment on the POS.</div>
                          </div>
                        )}
                        <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, marginBottom:3 }}>
                          <span style={{ color:'var(--t3)' }}>Name</span><span style={{ color:'var(--t1)', fontWeight:600 }}>{selectedBk.customer?.name || 'Guest'}</span>
                        </div>
                        <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, marginBottom:3 }}>
                          <span style={{ color:'var(--t3)' }}>Time</span><span style={{ color:'var(--t1)', fontWeight:600 }}>{storedTime(selectedBk.startTime)}</span>
                        </div>
                        <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, marginBottom:3 }}>
                          <span style={{ color:'var(--t3)' }}>Party</span><span style={{ color:'var(--t1)', fontWeight:600 }}>{selectedBk.covers} guests</span>
                        </div>
                        {selectedBk.customer?.phone && (
                          <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, marginBottom:3 }}>
                            <span style={{ color:'var(--t3)' }}>Phone</span><span style={{ color:'var(--t1)', fontWeight:600 }}>{selectedBk.customer.phone}</span>
                          </div>
                        )}
                        {selectedBk.packageId && (
                          <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, marginBottom:3 }}>
                            <span style={{ color:'var(--t3)' }}>Package</span><span style={{ color:'var(--t1)', fontWeight:600 }}><Icon name="package" size={13} style={{ display:'inline-block', verticalAlign:'-2px', marginRight:4 }} />{(packages || []).find(p => p.id === selectedBk.packageId)?.name || 'Package'}</span>
                          </div>
                        )}
                        {selectedBk.note && (
                          <div style={{ marginTop:4, fontSize:11, color:'var(--orn)', fontStyle:'italic', padding:'5px 8px', background:'rgba(249,115,22,.08)', borderRadius:6 }}>
                            <Icon name="note" size={12} style={{ display:'inline-block', verticalAlign:'-2px', marginRight:4 }} />{selectedBk.note}
                          </div>
                        )}
                      </div>
                    )}
                  </>
                );
              })()}
            </div>

            {/* v4.4.9: Guest (optional, post-seating) */}
            {selectedTable.session && (
              <div style={{ padding:16, borderBottom:'1px solid var(--bdr)' }}>
                <div style={{ fontSize:11, fontWeight:600, color:'var(--t3)', textTransform:'uppercase', letterSpacing:0.5, marginBottom:8 }}>
                  Guest
                </div>
                {selectedTable.session.customer?.phone ? (
                  <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap:8 }}>
                    <div style={{ flex:1, minWidth:0 }}>
                      <div style={{ fontSize:14, fontWeight:600, color:'var(--t1)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>
                        {selectedTable.session.customer.name || 'Guest'}
                      </div>
                      <div style={{ fontSize:12, color:'var(--t3)' }}>
                        {showPhone(selectedTable.session.customer.phone)}
                      </div>
                      {Array.isArray(selectedTable.session.customer.allergens) && selectedTable.session.customer.allergens.length > 0 && (
                        <div style={{ fontSize:11, color:'var(--orn)', marginTop:4 }}>
                          {selectedTable.session.customer.allergens.length} allergen filter{selectedTable.session.customer.allergens.length === 1 ? '' : 's'} active
                        </div>
                      )}
                    </div>
                    <button className="btn btn-ghost" style={{ height:32, padding:'0 10px', fontSize:12 }} onClick={()=>setShowCustomer(true)}>Edit</button>
                  </div>
                ) : (
                  <button className="btn btn-ghost" style={{ width:'100%', height:36, fontSize:13 }} onClick={()=>setShowCustomer(true)}>+ Add guest</button>
                )}
              </div>
            )}

            {/* Current items */}
            {selectedTable.session?.items?.length > 0 && (
              <div style={{ padding:'10px 16px', borderBottom:'1px solid var(--bdr)', flexShrink:0, maxHeight:200, overflowY:'auto' }}>
                <div style={{ fontSize:10, fontWeight:700, color:'var(--t3)', textTransform:'uppercase', letterSpacing:'.07em', marginBottom:8 }}>
                  Order · {selectedTable.session.items.reduce((s,i)=>s+i.qty,0)} items
                </div>
                {displayOrder(selectedTable.session.items).map(item=>{
                  const show=lineShow(item);
                  return (
                  <div key={item.uid} data-combo-pick={show.pick?'1':undefined} style={{ display:'flex', justifyContent:'space-between', fontSize:12, marginBottom:4, paddingLeft:show.pick?12:0 }}>
                    <div style={{ flex:1, color:show.pick?'var(--t3)':'var(--t2)' }}>
                      {item.qty>1&&<span style={{ color:'var(--t3)', marginRight:3 }}>{item.qty}×</span>}
                      {item.name}
                      {item.status==='sent'&&<span style={{ marginLeft:5, fontSize:9, color:'var(--grn)', fontWeight:700 }}>sent</span>}
                    </div>
                    <span style={{ color:'var(--t3)', fontFamily:'DM Mono,monospace', flexShrink:0 }}>{show.showAmount?money((item.price*item.qty)):''}</span>
                  </div>
                  );
                })}
              </div>
            )}

            {/* Actions */}
            <div style={{ padding:16, display:'flex', flexDirection:'column', gap:8 }}>
              {heldChecks.length > 0 && (
                <>
                  <button className="btn btn-acc btn-full" onClick={()=>handleAction('open_pos')} style={{ height:44, fontSize:14 }}>
                    {heldChecks.length > 1 ? `Select check (${heldChecks.length} open) →` : `Open ${heldChecks[0].label} →`}
                  </button>
                  <button className="btn btn-ghost btn-full" onClick={()=>newCheck(selectedTable)}>
                    <Icon name="plus" size={14} style={{ display:'inline-block', verticalAlign:'-2px', marginRight:4 }} />New check
                  </button>
                </>
              )}
              {heldChecks.length === 0 && !selectedTable.session && !selectedBk && (selectedTable.status==='available' || selectedTable.status==='reserved') && (
                <>
                  <button className="btn btn-acc btn-full" onClick={()=>handleAction('seat')} style={{ height:44, fontSize:14 }}>Seat guests →</button>
                  <button className="btn btn-ghost btn-full" onClick={()=>setShowReservation(true)}>Reserve table</button>
                </>
              )}
              {heldChecks.length === 0 && !selectedTable.session && selectedBk && (
                <>
                  {/* v5.6.27: seat THROUGH the booking — opens the session on the
                      primary table, carries guest + allergens, pre-loads package lines */}
                  <button className="btn btn-acc btn-full" onClick={async ()=>{
                    const primary = tables.find(t => t.id === selectedBk.primaryTableId);
                    const r = await seatBooking(selectedBk.id);
                    if (r?.ok) showToast(`${primary?.label || selectedTable.label} seated — ${selectedBk.covers} covers`, 'success');
                    // seatBooking already said why in words (table_open, table_seated_empty, and any
                    // refusal that returns text); never put its raw code on screen.
                    else if (!r?.text && r?.error !== 'table_open' && r?.error !== 'table_seated_empty') showToast(r?.error === 'unknown booking' ? 'This booking is not on the diary any more.' : 'Could not seat the booking', 'error');
                    setSelected(null);
                  }} style={{ height:44, fontSize:14 }}>Seat guests →</button>
                  <button className="btn btn-ghost btn-full" onClick={()=>setEditBooking(selectedBk)}><Icon name="pencil" size={14} style={{ display:'inline-block', verticalAlign:'-2px', marginRight:4 }} />Edit reservation</button>
                  <button className="btn btn-red btn-sm btn-full" style={{ height:32 }} onClick={()=>handleAction('cancel_reserve')}>Cancel reservation</button>
                </>
              )}
              {selectedTable.status==='open' && (
                <>
                  <button className="btn btn-acc btn-full" onClick={()=>handleAction('open_pos')} style={{ height:44, fontSize:14 }}>Open order →</button>
                  <button className="btn btn-ghost btn-full" onClick={()=>handleAction('close')}>Close table</button>
                </>
              )}
              {selectedTable.status==='occupied' && (() => {
                const picks = checksToPick(tables, selectedTable);
                return (
                  <>
                    {picks.length > 1 ? (
                      <button className="btn btn-acc btn-full" onClick={()=>{
                        setCheckSelectorTable(selectedTable);
                        setShowCheckSelector(true);
                      }} style={{ height:44, fontSize:14 }}>
                        Select check ({picks.length} open) →
                      </button>
                    ) : (
                      <button className="btn btn-acc btn-full" onClick={()=>handleAction('open_pos')} style={{ height:44, fontSize:14 }}>Add to order →</button>
                    )}
                    {/* 24 Nov 2026 (Peter): another check on the same table, under Add to order. */}
                    <button className="btn btn-ghost btn-full" onClick={()=>newCheck(selectedTable)}>
                      <Icon name="plus" size={14} style={{ display:'inline-block', verticalAlign:'-2px', marginRight:4 }} />New check
                    </button>
                    <button className="btn btn-ghost btn-full" style={{ borderColor:'var(--grn-b)', color:'var(--grn)' }}
                      onClick={()=>handleAction('open_pos')}>Take payment</button>
                    {/* v5.5.644: "Force close" removed — it called clearTable with no
                        payment, wiping an occupied table's whole order (lost tables &
                        orders). To clear an occupied table go through Take payment →
                        checkout (comp/void there is auditable). 'close' stays for the
                        empty-seated ('open') table path only. */}
                  </>
                );
              })()}
            </div>
          </>
        )}
      </div>

      {/* Seat modal */}
      {showSeat && selectedTable && (
        <SeatModal
          table={selectedTable}
          onConfirm={(opts)=>{ seatTable(selectedTable.id, opts); setShowSeat(false); setSelected(null); showToast(`${selectedTable.label} seated — ${opts.covers} covers`,'success'); }}
          onCancel={()=>setShowSeat(false)}
        />
      )}

      {showCheckSelector && checkSelectorTable && (
        <CheckSelectorModal
          parentTable={checkSelectorTable}
          onSelect={(tableId)=>{
            openTableInPOS(tableId);
            setShowCheckSelector(false);
            setCheckSelectorTable(null);
          }}
          onClose={()=>{ setShowCheckSelector(false); setCheckSelectorTable(null); }}
        />
      )}

      {showCustomer && selectedTable && selectedTable.session && (
        <CustomerModal
          orderType="dine-in"
          existing={selectedTable.session.customer || null}
          onConfirm={(c)=>{
            // Write customer onto the table session. POSSurface's v4.4.9 hydrate-on-mount
            // useEffect picks up customer + allergens next time staff enters POS.
            setSessionCustomer(selectedTable.id, c);
            setShowCustomer(false);
            showToast(c?.name ? `Guest "${c.name}" attached` : 'Guest attached', 'success');
          }}
          onCancel={()=>setShowCustomer(false)}
        />
      )}
      {showReservation && selectedTable && (
        <ReservationModal
          table={selectedTable}
          existing={null}
          onConfirm={async (res)=>{
            // v5.5.10: if the operator picked a returning guest from search, the
            // modal already passed the full customer record (with id + allergens
            // + opt-in flag). Skip the upsert+refetch dance in that case.
            // For new guests OR operator-edited fields, fall through to the
            // existing v4.6.67 upsert flow.
            let customerObj = res.customer || null;
            const fieldsMatchSelected = customerObj
              && customerObj.name === res.name
              && (customerObj.phone === res.phone || customerObj.phone_raw === res.phone);

            if (!fieldsMatchSelected && res.phone) {
              // Either no customer was selected, or operator edited away from the
              // selected one — upsert the typed-in fields, then refetch with allergens.
              try {
                const { upsertCustomer, _normalisePhone, _cachedOrgId } = useStore.getState();
                await upsertCustomer({ name: res.name, phone: res.phone });
                const phoneN = _normalisePhone(res.phone);
                if (phoneN && _cachedOrgId) {
                  // 29 Sep 2026: read back by the one phone match key, under every shape it is stored
                  const { data } = await readCustomerByPhone(supabase, {
                    orgId: _cachedOrgId, phone: phoneN, typed: res.phone, region: activePhoneRegion(),
                    cols: 'id, name, phone, phone_raw, email, allergens, marketing_opt_in',
                  });
                  if (data) customerObj = data;
                }
              } catch (err) {
                console.warn('[reservation customer upsert]', err?.message || err);
              }
            }
            // Strip our internal `customer` shape off res before saving — it goes
            // back as the explicit customer field on the reservation object.
            const { customer: _cust, ...resCore } = res;
            void _cust;
            // 30 Sep 2026 (Barnsley KDS #58 "6 expired"): the reservation keeps the guest, never
            // the customer RECORD's notes: seatTable puts this customer on the table's order and
            // the kitchen reads its notes (lib/orderCustomerNotes.js).
            const reservationWithCustomer = customerObj ? { ...resCore, customer: withoutRecordNotes(customerObj) } : resCore;
            setReservation(selectedTable.id, reservationWithCustomer);
            setShowReservation(false);
            showToast(`${selectedTable.label} reserved for ${res.name} at ${storedTime(res.time)}`, 'success');
          }}
          onCancel={()=>setShowReservation(false)}
        />
      )}
      {/* v5.6.27: EDIT mode, prefilled from the claiming booking. 16 Oct 2026 (bookings audit
          item 10): confirms through the store's editBooking (the guarded edit_booking write:
          the time and covers are checked against every other booking on the table under the
          venue lock), never a plain row update. The booking's tables and date stay as booked.
          A refusal keeps the sheet open and says why. Distinct path so setReservation stays
          create-only. */}
      {editBooking && selectedTable && (
        <ReservationModal
          table={selectedTable}
          existing={{
            name:      editBooking.customer?.name  || '',
            phone:     editBooking.customer?.phone || '',
            partySize: editBooking.covers,
            time:      editBooking.startTime,
            notes:     editBooking.note || '',
            customer:  editBooking.customer || null,
          }}
          onConfirm={async (res)=>{
            const customer = res.customer
              ? { ...res.customer, name: res.customer.name || res.name, phone: res.customer.phone || res.phone }
              : { ...(editBooking.customer || {}), name: res.name, phone: res.phone || null };
            const edit = useStore.getState().editBooking;
            const out = edit
              ? await edit(editBooking.id, { covers: res.partySize, startTime: res.time, note: res.notes, customer },
                  // 16 Oct 2026 review: the stamp the sheet opened with, so a change made on another
                  // device meanwhile (an allergen, an email) is refused, never written back over.
                  { editedBy: useStore.getState().staff?.name || null, expectedEditedAt: editBooking.customer?.edited_at || null })
              : { ok: false, error: 'Bookings are not loaded on this POS.' };
            if (!out?.ok) {
              showToast(`Booking NOT changed: ${out?.error || 'the change was refused'}`, 'error');
              return;
            }
            setEditBooking(null);
            showToast(`Booking updated: ${res.name} at ${storedTime(res.time)}`, 'success');
          }}
          onCancel={()=>setEditBooking(null)}
        />
      )}
    </div>
  );
}
