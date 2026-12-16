// src/surfaces/bookings/bits.jsx
//
// Table Bookings: tiny shared bits for the host-stand screens. Presentation
// helpers: status derivation, token tints, steppers, toggles and chips. No DB.
// The one store read is the venue clock (16 Oct 2026, below).

import { useCallback, useSyncExternalStore } from 'react';
import { toMin, DEFAULT_TURN_BANDS, DEFAULT_RULES } from '../../lib/bookings/optimiser.js';
import { venueToday, VENUE_CLOCK_TICK_MS } from '../../lib/bookings/venueClock.js';
import { useVenueClock } from './useVenueClock.js';
import { currencySymbol } from '../../lib/currency.js';
import { useStore } from '../../store';
import { activeWord } from '../../lib/venueWords.js';   // 5.12.313: UK and US words

export const mono = { fontFamily: 'var(--font-mono)' };

// -d / -b tints for tokens that only ship as a base colour (orn / uv / t3…).
export const tintBg = (col, pct = 13) => `color-mix(in srgb, ${col} ${pct}%, transparent)`;
export const tintBd = (col, pct = 32) => `color-mix(in srgb, ${col} ${pct}%, transparent)`;

// ── rules with defaults (screens must tolerate bookingRules === null) ─────────
export const FALLBACK_RULES = {
  ...DEFAULT_RULES,
  turnBands: DEFAULT_TURN_BANDS,
  serviceStart: '17:00',
  serviceEnd: '23:00',
  slotMinutes: 15,
  holdPerCover: 20,
  cancellationWindowHours: 24,
  protectLargeTables: true,
  pacingOverrideRequiresPin: true,
  joinGroups: [],
};
export const rulesOf = (r) => ({
  ...FALLBACK_RULES,
  ...(r || {}),
  turnBands: { ...DEFAULT_TURN_BANDS, ...(r?.turnBands || {}) },
});

// ── the venue clock (16 Oct 2026, audit item 8) ──────────────────────────────
// useVenueClock lives in ./useVenueClock.js (a hook file, so fast refresh keeps
// working); these two keep the old names on the venue clock.
// For event handlers (not render): the venue's today right now.
export const todayISO = () => venueToday(useStore.getState().locationConfig?.timezone);

// live minute-of-day on the venue clock (30s granularity is plenty for a diary)
export function useNowMin(intervalMs = VENUE_CLOCK_TICK_MS) {
  return useVenueClock(intervalMs).nowMin;
}

// ── status derivation ─────────────────────────────────────────────────────────
// nowMin === null ⇒ the diary is showing a day that is not today, so the
// late / due clock states do not apply.
// Host stands run on 11 inch iPads (1194px landscape, 834px portrait), where the
// fixed side panels leave the floor plan the SMALLEST region on screen. These
// styles are inline objects, so the globals.css media-query pattern cannot reach
// them; this hook is the equivalent seam. Matches the 1260px POS breakpoint.
export function useNarrowStand(breakpoint = 1260) {
  const q = `(max-width: ${breakpoint}px)`;
  const subscribe = useCallback((cb) => {
    if (typeof window === 'undefined' || !window.matchMedia) return () => {};
    const mq = window.matchMedia(q);
    mq.addEventListener('change', cb);
    return () => mq.removeEventListener('change', cb);
  }, [q]);
  const read = useCallback(
    () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(q).matches : false),
    [q],
  );
  return useSyncExternalStore(subscribe, read, () => false);
}

export const DUE_WINDOW = 15; // minutes before start that reads "due now"

// v5.7.21 truth rules: 'pending_payment' (amber, Awaiting payment) and
// 'expired' (grey) pass straight through; the late/due clock applies to both
// confirmed AND prepaid live bookings; and "Prepaid" is only ever shown when
// money is PROVEN — b.paidMinor is the captured booking_payments sum that
// loadBookings attaches (null = ledger not visible here → trust the row
// status). A prepay-package booking with no captured money reads Confirmed,
// never Prepaid (the pre-v5.7.21 lie that hid the Provo incident).
export function displayStatus(b, nowMin, packages = []) {
  if (!b) return 'confirmed';
  if (b.status && !['confirmed', 'prepaid'].includes(b.status)) return b.status; // pending_payment / expired / dining / departed / no_show / cancelled
  const start = toMin(String(b.startTime || '').slice(0, 5));
  if (Number.isFinite(nowMin)) {
    if (nowMin > start) return 'late';                       // past arrival, not seated
    if (nowMin >= start - DUE_WINDOW) return 'due';          // inside the grace window
  }
  const paidKnown = b.paidMinor != null;
  if (b.status === 'prepaid') {
    return paidKnown && !(b.paidMinor > 0) ? 'confirmed' : 'prepaid';
  }
  const pkg = b.packageId ? (packages || []).find((p) => p.id === b.packageId) : null;
  if (pkg?.paymentModel === 'prepay' && paidKnown && b.paidMinor > 0) return 'prepaid';
  return 'confirmed';
}

export const STATUS_META = {
  departed:  { col: 'var(--t3)',  label: 'Departed' },
  dining:    { col: 'var(--acc)', label: 'Dining' },
  late:      { col: 'var(--red)', label: 'Late' },
  due:       { col: 'var(--orn)', label: 'Due now' },
  confirmed: { col: 'var(--uv)',  label: 'Confirmed' },
  prepaid:   { col: 'var(--grn)', label: 'Prepaid' },
  no_show:   { col: 'var(--t4)',  label: 'No-show' },
  cancelled: { col: 'var(--t4)',  get label() { return activeWord('Cancelled'); } },
  // v5.7.21 pay-before-commit: holding the table while the guest pays (the
  // pg_cron sweep expires it at 20 minutes if they never do).
  pending_payment: { col: 'var(--orn)', label: 'Awaiting payment' },
  expired:         { col: 'var(--t4)',  label: 'Expired' },
};
export const statusMeta = (key) => STATUS_META[key] || STATUS_META.confirmed;

// The one status pill — diary inspector + diary list rows render the same badge
// from the same status→colour map above.
export function StatusBadge({ st, style = {} }) {
  const meta = statusMeta(st);
  return (
    <span className="badge" style={{
      background: tintBg(meta.col), border: `1px solid ${tintBd(meta.col)}`, color: meta.col,
      borderRadius: 20, padding: '3px 10px', fontSize: 10, fontWeight: 700, ...style,
    }}>{meta.label}</span>
  );
}

// 'expired' (v5.7.21) is dead: the guest never paid, the tables are freed.
export const isDead = (b) => !b || b.status === 'cancelled' || b.status === 'no_show' || b.status === 'expired';
export const isLive = (b) => !isDead(b) && b.status !== 'departed';

export const bookingName = (b) => b?.customer?.name || (b?.source === 'walk_in' ? 'Walk-in' : `Party of ${b?.covers || '?'}`);

// ── formatting ────────────────────────────────────────────────────────────────
// The venue's currency symbol (GBP prints exactly as before).
export const money = (n, dp = 0) => `${currencySymbol()}${Number(n || 0).toFixed(dp)}`;
export const initialsOf = (name) =>
  String(name || '?').trim().split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase() || '?';

// sessionTotal moved to src/lib/bookings/sessionTotal.js (10 Sep 2026 review):
// a pure helper, now tested, and no longer a react-refresh export here.

// ── tiny controls ─────────────────────────────────────────────────────────────
export function Chip({ active, danger, disabled, onClick, style = {}, children, title }) {
  const col = danger ? 'var(--red)' : 'var(--acc)';
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title={title}
      style={{
        minWidth: 40, height: 38, padding: '0 12px', borderRadius: 10, cursor: disabled ? 'not-allowed' : 'pointer',
        fontFamily: 'var(--font-mono)', fontSize: 14, fontWeight: 700,
        background: active ? tintBg(col) : 'var(--inset, var(--bg3))',
        border: `1.5px solid ${active ? tintBd(col) : 'var(--bdr)'}`,
        color: disabled ? 'var(--t4)' : active ? col : 'var(--t2)',
        transition: 'all 140ms cubic-bezier(.2,.8,.3,1)',
        ...style,
      }}
    >{children}</button>
  );
}

export function Stepper({ label, sub, value, onChange, step = 1, min = 0, max = 999, fmt = (v) => v }) {
  const clamp = (v) => Math.min(max, Math.max(min, v));
  const btn = {
    width: 32, height: 32, borderRadius: 9, background: 'var(--bg3)', border: '1px solid var(--bdr2)',
    color: 'var(--t1)', fontSize: 16, fontWeight: 700, cursor: 'pointer', display: 'grid', placeItems: 'center',
  };
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '10px 0', borderBottom: '1px solid var(--bdr)' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--t1)' }}>{label}</div>
        {sub && <div style={{ fontSize: 15, color: 'var(--t3)', marginTop: 2, lineHeight: 1.45 }}>{sub}</div>}
      </div>
      <button style={btn} onClick={() => onChange(clamp(Number(value) - step))} aria-label={`decrease ${label}`}>−</button>
      <div style={{ minWidth: 58, textAlign: 'center', fontSize: 15, fontWeight: 800, color: 'var(--t1)', ...mono }}>{fmt(value)}</div>
      <button style={btn} onClick={() => onChange(clamp(Number(value) + step))} aria-label={`increase ${label}`}>+</button>
    </div>
  );
}

export function ToggleRow({ label, sub, on, onToggle }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 0', borderBottom: '1px solid var(--bdr)' }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--t1)' }}>{label}</div>
        {sub && <div style={{ fontSize: 15, color: 'var(--t3)', marginTop: 2, lineHeight: 1.45 }}>{sub}</div>}
      </div>
      <button
        onClick={onToggle}
        aria-pressed={!!on}
        style={{
          width: 44, height: 26, borderRadius: 999, border: '1px solid var(--bdr2)', cursor: 'pointer',
          background: on ? 'var(--acc)' : 'var(--bg5)', position: 'relative', transition: 'background 180ms',
          flexShrink: 0, padding: 0,
        }}
      >
        <span style={{
          position: 'absolute', top: 2, left: on ? 21 : 2, width: 20, height: 20, borderRadius: 999,
          background: 'var(--white, var(--t1))', transition: 'left 180ms', boxShadow: 'var(--sh)',
        }} />
      </button>
    </div>
  );
}

export function SectionTitle({ n, children }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 9, marginBottom: 12 }}>
      {n != null && (
        <span style={{
          width: 22, height: 22, borderRadius: 999, display: 'grid', placeItems: 'center', flexShrink: 0,
          background: tintBg('var(--acc)'), border: `1px solid ${tintBd('var(--acc)')}`,
          color: 'var(--acc)', fontSize: 11, fontWeight: 800, ...mono,
        }}>{n}</span>
      )}
      <span style={{ fontSize: 13, fontWeight: 800, color: 'var(--t1)', letterSpacing: '-0.01em' }}>{children}</span>
    </div>
  );
}

export function EmptyNote({ title, sub }) {
  return (
    <div className="sv-glass" style={{ padding: '30px 20px', textAlign: 'center', borderRadius: 18 }}>
      <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--t2)' }}>{title}</div>
      {sub && <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 6, ...mono }}>{sub}</div>}
    </div>
  );
}


// ── pre-order state for a booking (Peter, 13 Aug: "needs to be clear what
// package someone has booked and if they haven't done their pre order").
// complete = one choice per guest per choice-course. null = no choices needed.
// One colour per course, matching the POS's COURSE_COLORS (POSSurface.jsx) so
// a course reads the same colour from the package builder to the pass.
export const COURSE_COLORS = {
  0: '#22d3ee',   // Immediate / on arrival — cyan
  1: '#22c55e',   // Course 1 (starters) — green
  2: '#3b82f6',   // Course 2 (mains) — blue
  3: '#e8a020',   // Course 3 (desserts) — amber
};
export const courseColor = (c) => COURSE_COLORS[c ?? 0] || COURSE_COLORS[1];

export function preorderStateFor(b, packages = []) {
  if (!b?.packageId) return null;
  const pkg = packages.find((p) => p.id === b.packageId);
  if (!pkg?.requiresPreorder) return null;
  const groups = new Set((pkg.lines || []).filter((l) => l.isPreorderChoice).map((l) => l.course ?? 0));
  if (!groups.size) return null;
  const needed = groups.size * (b.covers || 1);
  const have = b.preorderCount || 0;
  if (have >= needed) return { state: 'complete', have, needed };
  if (have > 0) return { state: 'partial', have, needed };
  return { state: 'missing', have: 0, needed };
}
