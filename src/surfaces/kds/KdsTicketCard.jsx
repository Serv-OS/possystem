// src/surfaces/kds/KdsTicketCard.jsx
//
// The ticket card and the expanded (pop out) ticket, v5.8.66. Sizes, colours and
// spacing are the design handoff's (design_handoff_kds/README.md), plus what Peter
// kept from the old board: a tick box per item on the card AND in the pop out, the
// staff name (switchable), covers (switchable) and the red LATE glow and pulse.
//
// SIZES: Peter kept today's automatic columns (6 across on his big screen), which are
// narrower than the design's cards, and chose "keep columns, smaller text". Names and
// item names keep the design size and step down only when one long word would otherwise
// split ("Christodo ulou"); the padding, timer and qty chip around them scale with the
// column (`scale` is 1 at the design's 380px card, see src/lib/kds/kdsFit.js).
//
// Overlays use top/right/bottom/left, never `inset`: inset needs Chrome 87 and the build
// targets the Chrome 80 WebView on older Sunmi screens.
//
// Components live at module scope and the card is memoised. The board re-renders every
// second for the clock, and a component declared inside it would remount every card on
// every tick (the old board declared TicketCard inside KDSSurface).

import { memo, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { identityParts, formatElapsed, statusOf } from '../../lib/kds/kdsTicket';
import { KDS_NOTE_MAX, cleanKdsNote } from '../../lib/kds/kdsOrderNote';
import { kdsVisibleNote } from '../../lib/kioskStaffFlags';
import { allergyLine } from '../../lib/allergyDeclared';   // 5.12.283
import { NEW_CUSTOMER_LABEL } from '../../lib/tillOrderType';   // 5 Nov 2026: the Order details pop up
import { scaled, breakableWords, fitFontSize } from '../../lib/kds/kdsFit';
import { BUMP_NOT_SAVED } from '../../lib/kds/kdsLinkHealth';
import { C, SANS, MONO, LATE_PULSE, ghostBtn } from './kdsStyles';
import { Icon } from '../../components/ServOSIcons';
import { stripEmoji } from '../../lib/emojiIcons';
// v5.11.93 (multi site stock Drop 2): the recipe card for staff, from the item in the pop out.
import { getActiveLocationSync } from '../../lib/supabase';
import KdsRecipeCard from './KdsRecipeCard';

const recipeBtn = { ...ghostBtn(false), padding: '8px 16px', minHeight: 40, font: `600 14px ${SANS}`, flex: 'none', alignSelf: 'flex-start' };

const HELD_TIMER = { label: 'ON HOLD', c: '#AEB8B3', bg: 'rgba(255,255,255,.07)' };

// ── fit text ──────────────────────────────────────────────────────────────────
// Text is measured on a canvas, so it must be re-measured once the web fonts arrive,
// or a fallback font's widths would be used.
let fontsVersion = 0;
const fontListeners = new Set();
function subscribeFonts(cb) {
  fontListeners.add(cb);
  return () => fontListeners.delete(cb);
}
if (typeof document !== 'undefined' && document.fonts?.addEventListener) {
  const bump = () => { fontsVersion += 1; fontListeners.forEach(l => l()); };
  document.fonts.addEventListener('loadingdone', bump);
  document.fonts.ready?.then(bump).catch(() => {});
}
const useFontsVersion = () => useSyncExternalStore(subscribeFonts, () => fontsVersion, () => 0);

let measureCtx = null;
function widestWordPx(text, weight, px, family) {
  if (typeof document === 'undefined') return 0;
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  if (!measureCtx) return 0;
  measureCtx.font = `${weight} ${px}px ${family}`;
  return breakableWords(text).reduce((w, word) => Math.max(w, measureCtx.measureText(word).width), 0);
}

/**
 * A block of text whose font steps down (to minPx) when its widest word is wider than
 * the line. The size is written straight to the element, not to React state, so a
 * resize never re-renders the card.
 */
function FitText({ text, maxPx, minPx, weight, family = SANS, style }) {
  const ref = useRef(null);
  const fonts = useFontsVersion();
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const size = fitFontSize({ maxPx, minPx, available: el.clientWidth, widestAtMax: widestWordPx(text, weight, maxPx, family) });
      el.style.fontSize = `${size}px`;
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [text, maxPx, minPx, weight, family, fonts]);
  return (
    <div ref={ref} style={{ ...style, fontFamily: family, fontWeight: weight, fontSize: maxPx, overflowWrap: 'anywhere' }}>{text}</div>
  );
}

// ── sizes ─────────────────────────────────────────────────────────────────────
/**
 * Card sizes at a scale (1 = the design). The pop out always uses the design's big sizes.
 * The words staff read (name, items, modifiers, notes) stay at the design size and only
 * step down, word by word, through FitText when a word would not fit. A first pass that
 * scaled everything took names to 16px on a 6 across board, smaller than the old board's
 * 22px, so only the chrome around the words scales: padding, gaps, timer, qty chip.
 */
function cardSizes(s) {
  return {
    padX: scaled(16, s, 12), padTop: scaled(14, s, 11), headGap: scaled(12, s, 8),
    headline: 25, headlineMin: 15,
    ident: scaled(14, s, 13), meta: 13,
    timerPad: `${scaled(8, s, 6)}px ${scaled(12, s, 8)}px`, timerLabel: 10, timerValue: scaled(26, s, 20),
    badge: 12, badgePad: `${scaled(4, s, 3)}px ${scaled(9, s, 7)}px`,
    course: 12,
    bodyGap: scaled(9, s, 7), lineGap: scaled(11, s, 8),
    chip: scaled(30, s, 26), chipFont: scaled(17, s, 15), chipPad: scaled(7, s, 5),
    item: 19, itemMin: 14, mods: 15, allergen: 13,
    note: 15, notePad: `${scaled(8, s, 6)}px ${scaled(11, s, 8)}px`,
    footPad: scaled(12, s, 9),
  };
}
const MODAL = {
  headline: 46, headlineMin: 26, ident: 20, meta: 17, badge: 15, course: 15,
  timerPad: '14px 22px', timerLabel: 12, timerValue: 44,
  chip: 52, chipFont: 28, chipPad: 12, lineGap: 18,
  item: 30, itemMin: 18, mods: 23, allergen: 19, note: 20, notePad: '14px 18px',
};

const modalGhost = {
  border: '1px solid rgba(255,255,255,.18)', background: 'transparent', color: C.ghost, borderRadius: 14,
  padding: '0 28px', height: 64, font: `700 20px ${SANS}`, cursor: 'pointer',
};

const modalBump = {
  border: 0, background: C.bump, color: C.bumpInk, borderRadius: 14, padding: '0 56px', height: 64,
  font: `800 24px ${SANS}`, cursor: 'pointer',
};

/** Accent for the top bar and course chip: the type colour, or the time status colour. */
function accentOf(view, st, settings) {
  return settings.colour === 'status' ? st.c : view.type.c;
}

function Badge({ view, font, pad }) {
  const c = view.type.c;
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', borderRadius: 6, padding: pad,
      font: `700 ${font}px ${MONO}`, letterSpacing: '.1em', color: c, background: `${c}1F`,
    }}>{view.type.label}</span>
  );
}

// 5 Nov 2026 (Peter): Yes to "New customer?" on the till's Order details pop up. Filled, not
// tinted like the type badge, so it reads at a glance from across the pass.
// 5.12.283 (Peter, 10 Dec 2026): the allergies selected on the POS for this order. Solid red,
// full width, wraps, above everything else on the card. Nothing shows when there are none.
function AllergyBanner({ view, font }) {
  const list = Array.isArray(view.allergy) ? view.allergy : [];
  if (!list.length) return null;
  return (
    <div role="alert" style={{
      borderRadius: 6, padding: '6px 10px', background: '#D7263D', color: '#FFFFFF',
      font: `800 ${font}px ${MONO}`, letterSpacing: '.06em', lineHeight: 1.3, overflowWrap: 'anywhere',
    }}>{allergyLine(list)}</div>
  );
}

function NewCustomerBadge({ view, font, pad }) {
  if (!view.newCustomer) return null;
  return (
    <span style={{
      display: 'inline-flex', alignItems: 'center', borderRadius: 6, padding: pad,
      font: `800 ${font}px ${MONO}`, letterSpacing: '.1em', color: '#0F1211', background: '#FFFFFF',
    }}>{NEW_CUSTOMER_LABEL}</span>
  );
}

function TimerBlock({ label, value, colour, bg, pad, labelPx, valuePx, pulse = false }) {
  return (
    <div style={{
      flex: 'none', textAlign: 'center', borderRadius: 11, padding: pad,
      color: colour, background: bg, animation: pulse ? LATE_PULSE : 'none',
    }}>
      <div style={{ font: `700 ${labelPx}px ${MONO}`, letterSpacing: '.12em', opacity: 0.85, whiteSpace: 'nowrap' }}>{label}</div>
      {value != null && <div style={{ font: `700 ${valuePx}px/1 ${MONO}`, marginTop: 2, whiteSpace: 'nowrap' }}>{value}</div>}
    </div>
  );
}

function CourseChip({ label, accent, font, big = false }) {
  return (
    <div style={{
      alignSelf: 'flex-start', border: `1px solid ${accent}66`, color: accent, borderRadius: 7,
      padding: big ? '6px 12px' : '4px 10px', font: `700 ${font}px ${MONO}`, letterSpacing: '.08em',
    }}>{label}</div>
  );
}

/**
 * Tick one item as made; tap it again to untick (v5.9.96, Peter: a tick by accident must come off).
 * At least a 44px touch area around a box the size of the qty chip.
 */
function TickBox({ ticked, onTick, size, big, disabled = false }) {
  const pad = Math.max(0, Math.ceil((44 - size) / 2));
  return (
    <button type="button" disabled={disabled} aria-pressed={ticked}
      aria-label={ticked ? 'Item done, tap to untick' : 'Mark item done'}
      onClick={(e) => { e.stopPropagation(); if (!disabled) onTick(); }}
      style={{
        flex: 'none', appearance: 'none', background: 'transparent', border: 0, padding: pad, margin: -pad,
        cursor: disabled ? 'default' : 'pointer', display: 'flex',
      }}>
      <span style={{
        width: size, height: size, borderRadius: big ? 14 : 9, display: 'flex', alignItems: 'center', justifyContent: 'center',
        border: `1.5px solid ${ticked ? C.bump : 'rgba(255,255,255,.22)'}`,
        background: ticked ? C.bump : 'transparent', color: C.bumpInk,
        font: `900 ${Math.round(size * 0.56)}px ${SANS}`,
      }}>{ticked ? '✓' : ''}</span>
    </button>
  );
}

// onRecipe (v5.11.93, the pop out only): opens the recipe card of the till product on this line.
function LineRow({ line, big, z, onTick, canTick, showTick, onRecipe = null }) {
  // Crossed out only when ticked HERE. A line its own kitchen screen has finished (a pass screen,
  // lib/kds/kdsPassReady.js) is not crossed out: it gets a green READY mark instead, so the pass
  // can still tick it off itself (Peter, 14 Dec 2026: "it needs some kind of symbol on the other
  // screens to say that item is ready").
  const done = line.bumped;
  const ready = line.ready === true;
  return (
    <div style={{
      display: 'flex', gap: z.lineGap, alignItems: 'flex-start', width: '100%',
      opacity: done ? 0.35 : 1,
      ...(big ? { paddingBottom: 16, borderBottom: `1px solid ${C.row}` } : null),
    }}>
      {showTick && <TickBox ticked={done} onTick={onTick} size={z.chip} big={big} disabled={!canTick} />}
      <span style={{
        flex: 'none', minWidth: z.chip, height: z.chip, padding: `0 ${z.chipPad}px`,
        borderRadius: big ? 14 : 9, background: big ? 'rgba(255,255,255,.09)' : 'rgba(255,255,255,.08)', color: '#fff',
        font: `700 ${z.chipFont}px ${MONO}`, display: 'flex', alignItems: 'center', justifyContent: 'center',
        textDecoration: done ? 'line-through' : 'none',
      }}>{line.qty}</span>
      <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: big ? 6 : 3 }}>
        <FitText text={line.name} maxPx={z.item} minPx={z.itemMin} weight={big ? 800 : 700}
          style={{ lineHeight: big ? 1.15 : 1.2, color: big ? '#fff' : C.item, textDecoration: done ? 'line-through' : 'none' }} />
        {line.mods.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: big ? 3 : 2 }}>
            {line.mods.map((m, i) => (
              <div key={i} style={{ font: `600 ${z.mods}px/${big ? 1.25 : 1.3} ${SANS}`, color: C.mods, overflowWrap: 'anywhere', display: 'flex', alignItems: 'baseline', gap: 6 }}>{/^\u{1F4DD}/u.test(m) && <Icon name="note" size={z.mods} style={{ alignSelf: 'center' }} />}{stripEmoji(m)}</div>
            ))}
          </div>
        )}
        {line.allergen && (
          <div style={{ font: `700 ${z.allergen}px ${MONO}`, letterSpacing: big ? 0 : '.06em', color: C.allergen, overflowWrap: 'anywhere' }}><Icon name="warn" size={z.allergen} style={{ display: 'inline-block', verticalAlign: '-2px', marginRight: 4 }} />{line.allergen}</div>
        )}
      </div>
      {ready && (
        <span role="status" aria-label="Ready on its kitchen screen" style={{
          flex: 'none', alignSelf: 'flex-start', display: 'inline-flex', alignItems: 'center', gap: big ? 6 : 4,
          padding: big ? '5px 12px' : '2px 8px', borderRadius: 999,
          background: 'rgba(34,197,94,.16)', border: `1px solid ${C.bump}`, color: C.bump,
          font: `700 ${big ? 16 : Math.max(11, Math.round(z.mods * 0.85))}px ${MONO}`, letterSpacing: '.06em', whiteSpace: 'nowrap',
        }}><Icon name="check" size={big ? 16 : Math.max(11, Math.round(z.mods * 0.85))} />READY</span>
      )}
      {big && onRecipe && line.itemId ? (
        <button type="button" className="kds-ghost" onClick={() => onRecipe(line.itemId)} style={recipeBtn}>Recipe</button>
      ) : null}
    </div>
  );
}

/**
 * The order's note (amber, from the till or the customer) or, with `kitchen`, the kitchen's own
 * note (green, typed on a kitchen screen, 30 Sep 2026) so the two never read as one.
 */
function NoteBlock({ note, big, z, kitchen = false }) {
  const edge = kitchen ? C.bump : C.allergen;
  const bg = kitchen ? (big ? 'rgba(34,197,94,.12)' : 'rgba(34,197,94,.1)') : (big ? 'rgba(255,196,107,.1)' : 'rgba(255,196,107,.09)');
  return (
    <div style={{
      width: '100%', borderLeft: `${big ? 4 : 3}px solid ${edge}`,
      background: bg,
      padding: z.notePad, borderRadius: big ? '0 10px 10px 0' : '0 8px 8px 0',
      font: `${big ? 700 : 600} ${z.note}px ${SANS}`, color: kitchen ? C.mods : C.note, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
      textAlign: 'left',
    }}>
      {kitchen && <div style={{ font: `700 ${Math.max(10, Math.round(z.note * 0.72))}px ${MONO}`, letterSpacing: '.12em', color: C.bump, marginBottom: 3 }}>KITCHEN</div>}
      {note}
    </div>
  );
}

/**
 * The note box in the pop out (Peter, 30 Sep 2026: "when you click on the order it pops up on
 * the screen"). Big text for a kitchen tablet's on screen keyboard, capped at KDS_NOTE_MAX.
 * Save writes the note to every row of the order (KDSSurface.saveNote); the same box clears it.
 */
function KitchenNoteEditor({ note, onSave, saving }) {
  const [text, setText] = useState(note || '');
  const [editing, setEditing] = useState(false);
  const shown = editing ? text : (note || '');
  const changed = cleanKdsNote(text) !== cleanKdsNote(note);
  const start = () => { setText(note || ''); setEditing(true); };
  const save = async () => {
    if (!changed) { setEditing(false); return; }
    const ok = await onSave(cleanKdsNote(text));
    if (ok) setEditing(false);
  };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, width: '100%' }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ font: `700 12px ${MONO}`, letterSpacing: '.16em', color: C.meta3 }}>NOTE FOR THE KITCHEN</div>
        {editing && <div style={{ font: `600 14px ${MONO}`, color: shown.length >= KDS_NOTE_MAX ? C.allergen : C.meta3 }}>{shown.length} / {KDS_NOTE_MAX}</div>}
      </div>
      {editing ? (
        <textarea autoFocus value={text} maxLength={KDS_NOTE_MAX} rows={3}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false); }}
          placeholder="Type a note staff on every kitchen screen will see on this order"
          style={{
            width: '100%', boxSizing: 'border-box', resize: 'none', outline: 'none',
            font: `600 22px/1.3 ${SANS}`, color: '#fff', background: 'rgba(255,255,255,.06)',
            border: `1px solid ${C.bump}`, borderRadius: 14, padding: '14px 18px', minHeight: 110,
          }} />
      ) : (
        <button type="button" onClick={start} style={{
          width: '100%', textAlign: 'left', cursor: 'pointer', appearance: 'none',
          font: `600 20px/1.3 ${SANS}`, color: note ? C.mods : C.meta2, background: 'rgba(255,255,255,.04)',
          border: `1px dashed ${note ? C.bump : 'rgba(255,255,255,.22)'}`, borderRadius: 14, padding: '14px 18px', minHeight: 64,
          whiteSpace: 'pre-wrap', overflowWrap: 'anywhere',
        }}>{note || 'Tap to add a note for the kitchen'}</button>
      )}
      {editing && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button type="button" className="kds-bump-lg" disabled={saving || !changed} onClick={save}
            style={{ ...modalBump, padding: '0 34px', height: 56, font: `800 20px ${SANS}`, opacity: saving || !changed ? 0.5 : 1 }}>
            {saving ? 'Saving' : 'Save note'}
          </button>
          {note && (
            <button type="button" className="kds-ghost" disabled={saving} onClick={async () => { const ok = await onSave(null); if (ok) setEditing(false); }}
              style={{ ...modalGhost, height: 56, font: `700 18px ${SANS}` }}>Clear note</button>
          )}
          <button type="button" className="kds-ghost" disabled={saving} onClick={() => setEditing(false)}
            style={{ ...modalGhost, height: 56, font: `700 18px ${SANS}` }}>Cancel</button>
        </div>
      )}
    </div>
  );
}

/**
 * The void notice. 30 Sep 2026 (Peter, Coffee Boy): a void now reaches the kitchen. The till
 * flags the voided lines on the ticket row; they show here struck through under a red block so
 * the cook stops that line. Every line voided reads "ORDER VOIDED": the kitchen bumps it.
 */
const VOID_RED = '#FF6B6B';
function VoidBlock({ voids, big, z }) {
  if (!voids || !voids.lines.length) return null;
  return (
    <div style={{
      width: '100%', borderLeft: `${big ? 4 : 3}px solid ${VOID_RED}`,
      background: 'rgba(255,107,107,.12)',
      padding: z.notePad, borderRadius: big ? '0 10px 10px 0' : '0 8px 8px 0',
      display: 'flex', flexDirection: 'column', gap: big ? 6 : 3, textAlign: 'left',
    }}>
      <div style={{ font: `800 ${z.note}px ${MONO}`, letterSpacing: '.06em', color: VOID_RED }}>⊘ {voids.label}</div>
      {voids.lines.map(l => (
        <div key={l.index} style={{ font: `${big ? 700 : 600} ${z.note}px ${SANS}`, color: '#fff', textDecoration: 'line-through', overflowWrap: 'anywhere' }}>
          {l.qty}× {l.name}
        </div>
      ))}
      {voids.all && <div style={{ font: `600 ${z.note}px ${SANS}`, color: C.ghost }}>Do not make. Bump to clear.</div>}
    </div>
  );
}

/**
 * "Till 2  |  #43". Each segment stays in one piece ("#CA-5BEPG" must never split);
 * a narrow card wraps between segments instead.
 */
function Identity({ parts, font }) {
  // The pipe travels with the segment before it ("Deliveroo  |"), so a wrapped line
  // starts with the number, never with a stray pipe. Two no-break spaces each side.
  const last = parts.length - 1;
  return (
    <span style={{ font: `700 ${font}px ${MONO}`, color: C.ident, letterSpacing: '.02em', minWidth: 0 }}>
      {parts.map((p, i) => (
        <span key={i}>
          <span style={{ display: 'inline-block', maxWidth: '100%', overflowWrap: 'anywhere' }}>
            {i < last ? `${p}\u00a0\u00a0|\u00a0` : p}
          </span>
          {i < last ? ' ' : null}
        </span>
      ))}
    </span>
  );
}

/** Shared by card and pop out: identity, and the covers / staff line. */
function headParts(view, settings) {
  const show = settings.show;
  const ident = identityParts(view.meta, view.headline, { showSource: show.source });
  const meta = [show.covers ? view.coversLabel : null, show.staff ? view.staff : null].filter(Boolean).join(' · ');
  return { ident, meta };
}

function timerProps(view, mins, settings, mode) {
  if (mode === 'history') {
    return { label: 'BUMPED', value: view.bumpedLabel || null, colour: C.ident, bg: 'rgba(255,255,255,.07)', pulse: false };
  }
  if (view.held) return { label: HELD_TIMER.label, value: formatElapsed(mins), colour: HELD_TIMER.c, bg: HELD_TIMER.bg, pulse: false };
  const st = statusOf(mins, settings.caution, settings.late);
  return { label: st.label, value: formatElapsed(mins), colour: st.c, bg: st.bg, pulse: st.key === 'late' };
}

/**
 * One card on the board.
 *   mode  'live' (Bump + Hold) or 'history' (Recall)
 *   scale 1 at the design card width, smaller on narrow columns
 */
export const KdsTicketCard = memo(function KdsTicketCard({ view, mins, settings, scale = 1, mode = 'live', onOpen, onBump, onHold, onResume, onBumpItem, onRecall }) {
  const show = settings.show;
  const compact = settings.density === 'compact';
  const z = cardSizes(scale);
  const st = statusOf(mins, settings.caution, settings.late);
  const accent = accentOf(view, st, settings);
  const held = mode === 'live' && view.held;
  const late = mode === 'live' && !held && st.key === 'late';
  const { ident, meta } = headParts(view, settings);
  const timer = timerProps(view, mins, settings, mode);
  const canTick = mode === 'live' && !held;
  // 12 Oct 2026 (K1): this card is back because its bump could not be saved for ten minutes.
  const notSaved = mode === 'live' && view.unsaved === 'bump';
  // CHECK ID (a kiosk order with alcohol) shows even with Kitchen notes switched off.
  const note = kdsVisibleNote(view.note, show.notes);

  return (
    <div style={{
      display: 'flex', flexDirection: 'column', background: C.card, borderRadius: 16, overflow: 'hidden',
      border: late ? '1.5px solid rgba(255,107,107,.33)' : `1px solid ${held ? 'rgba(255,255,255,.22)' : C.line}`,
      boxShadow: late ? '0 0 24px rgba(255,107,107,.2)' : 'none',
      opacity: held ? 0.55 : 1, paddingBottom: compact ? 0 : 2, minWidth: 0,
    }}>
      <div style={{ height: 5, background: accent, flex: 'none' }} />

      <div onClick={() => onOpen(view.id)} style={{ cursor: 'pointer', padding: `${z.padTop}px ${z.padX}px 0`, display: 'flex', alignItems: 'flex-start', gap: z.headGap }}>
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 7 }}>
          <AllergyBanner view={view} font={Math.max(13, z.badge + 2)} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <Badge view={view} font={z.badge} pad={z.badgePad} />
            <NewCustomerBadge view={view} font={z.badge} pad={z.badgePad} />
            {ident.length > 0 && <Identity parts={ident} font={z.ident} />}
          </div>
          {show.name && (
            <FitText text={view.headline} maxPx={z.headline} minPx={z.headlineMin} weight={800}
              style={{ lineHeight: 1.12, letterSpacing: '-.01em', textWrap: 'pretty' }} />
          )}
          {meta && <div style={{ font: `400 ${z.meta}px/1.5 ${MONO}`, color: C.meta2, overflowWrap: 'anywhere' }}>{meta}</div>}
        </div>
        {show.timer && <TimerBlock {...timer} pad={z.timerPad} labelPx={z.timerLabel} valuePx={z.timerValue} />}
      </div>

      <div role="button" tabIndex={0} onClick={() => onOpen(view.id)}
        onKeyDown={(e) => {
          // Only when the body itself has focus: Enter on a focused tick box must tick it.
          if (e.target !== e.currentTarget) return;
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(view.id); }
        }}
        style={{ cursor: 'pointer', padding: `${z.padTop}px ${z.padX}px ${z.footPad}px`, display: 'flex', flexDirection: 'column', gap: z.bodyGap, width: '100%', textAlign: 'left' }}>
        <VoidBlock voids={view.voids} big={false} z={z} />
        {view.groups.map(g => (
          <div key={g.course} style={{ display: 'flex', flexDirection: 'column', gap: z.bodyGap }}>
            {show.course && <CourseChip label={g.label} accent={accent} font={z.course} />}
            {g.lines.map(l => (
              <LineRow key={l.index} line={l} big={false} z={z} canTick={canTick} showTick={mode === 'live'} onTick={() => onBumpItem(view.id, l.index)} />
            ))}
          </div>
        ))}
        {note && <NoteBlock note={note} big={false} z={z} />}
        {view.kdsNote && <NoteBlock note={view.kdsNote} big={false} z={z} kitchen />}
      </div>

      {notSaved && (
        <div style={{ marginTop: 'auto', padding: `0 ${z.footPad}px 8px` }}>
          <BumpNotSaved big={false} onRetry={() => onBump(view.id)} />
        </div>
      )}
      <div style={{ marginTop: notSaved ? 0 : 'auto', padding: `0 ${z.footPad}px ${z.footPad}px`, display: 'flex', gap: 8 }}>
        {mode === 'history' ? (
          <button type="button" onClick={() => onRecall(view.id)} style={bumpStyle(compact, scale)}>↺ Recall</button>
        ) : (
          <>
            <button type="button" onClick={() => onBump(view.id)} style={bumpStyle(compact, scale)}>Bump ✓</button>
            <button type="button" className="kds-hold" aria-label={held ? 'Resume' : 'Hold'} onClick={() => (held ? onResume(view.id) : onHold(view.id))}
              style={{
                flex: 'none', width: scaled(52, scale, 44), minHeight: 44, border: '1px solid rgba(255,255,255,.16)', background: 'rgba(255,255,255,.05)',
                color: C.ghost, borderRadius: 12, font: `700 16px ${SANS}`, cursor: 'pointer',
              }}>{held ? '▶' : '❚❚'}</button>
          </>
        )}
      </div>
    </div>
  );
});

/**
 * 12 Oct 2026, Barnsley (K1): a bump that could not be saved for ten minutes brings its card back,
 * and the card SAYS so. Before, the ticket simply reappeared ("recalling items without us touching
 * anything"). The whole strip is a button: one tap sends the same bump again.
 */
function BumpNotSaved({ big, onRetry }) {
  return (
    <button type="button" onClick={(e) => { e.stopPropagation(); onRetry(); }} style={{
      width: '100%', border: '1.5px solid #FF6B6B', background: 'rgba(255,107,107,.18)', color: '#FFFFFF',
      borderRadius: big ? 14 : 12, padding: big ? '16px 20px' : '10px 12px', minHeight: 44,
      font: `800 ${big ? 22 : 16}px/1.25 ${SANS}`, textAlign: 'left', cursor: 'pointer',
    }}>{BUMP_NOT_SAVED}</button>
  );
}

/** Bump keeps the design's 52px (44px compact) height at every scale: it is the main touch target. */
function bumpStyle(compact, scale) {
  return {
    flex: 1, border: 0, background: C.bump, color: C.bumpInk, borderRadius: 12,
    height: compact ? 44 : 52, font: `800 ${compact ? scaled(17, scale, 15) : scaled(19, scale, 16)}px ${SANS}`, cursor: 'pointer',
  };
}

/** The expanded ticket in the centre of the screen, always at the design's big sizes. */
export function KdsTicketModal({ view, mins, settings, mode = 'live', onClose, onBump, onHold, onResume, onBumpItem, onRecall, onSaveNote, noteSaving = false }) {
  const show = settings.show;
  const z = MODAL;
  const st = statusOf(mins, settings.caution, settings.late);
  const accent = accentOf(view, st, settings);
  const held = mode === 'live' && view.held;
  const { ident, meta } = headParts(view, settings);
  const timer = timerProps(view, mins, settings, mode);
  const canTick = mode === 'live' && !held;
  const note = kdsVisibleNote(view.note, show.notes);
  // v5.11.93: the till product whose recipe card is open over this ticket (null: none).
  const [recipeFor, setRecipeFor] = useState(null);

  return (
    <div onClick={onClose} style={{
      position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, background: 'rgba(6,8,7,.72)', backdropFilter: 'blur(3px)', WebkitBackdropFilter: 'blur(3px)',
      display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 44, zIndex: 20,
    }}>
      <div onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" style={{
        position: 'relative',
        width: 1040, maxWidth: '100%', maxHeight: '100%', background: C.modal, border: `1px solid ${C.modalEdge}`,
        borderRadius: 22, overflow: 'hidden', display: 'flex', flexDirection: 'column',
        boxShadow: '0 40px 90px rgba(0,0,0,.6)', animation: 'kdsKfade .16s ease',
      }}>
        <div style={{ height: 8, background: accent, flex: 'none' }} />
        <div style={{ padding: '26px 32px 22px', display: 'flex', alignItems: 'flex-start', gap: 24, borderBottom: `1px solid ${C.line}`, flex: 'none' }}>
          <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <AllergyBanner view={view} font={Math.max(16, z.badge + 6)} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <Badge view={view} font={z.badge} pad="4px 9px" />
              <NewCustomerBadge view={view} font={z.badge} pad="4px 9px" />
              {ident.length > 0 && <Identity parts={ident} font={z.ident} />}
            </div>
            <FitText text={view.headline} maxPx={z.headline} minPx={z.headlineMin} weight={800}
              style={{ lineHeight: 1.05, letterSpacing: '-.02em', color: '#fff' }} />
            {meta && <div style={{ font: `400 ${z.meta}px ${MONO}`, color: C.meta1, overflowWrap: 'anywhere' }}>{meta}</div>}
          </div>
          {show.timer && <TimerBlock {...timer} pad={z.timerPad} labelPx={z.timerLabel} valuePx={z.timerValue} />}
        </div>

        <div style={{ flex: 1, minHeight: 0, overflow: 'auto', padding: '22px 32px', display: 'flex', flexDirection: 'column', gap: 16 }}>
          {mode === 'live' && view.unsaved === 'bump' && <BumpNotSaved big onRetry={() => onBump(view.id)} />}
          <VoidBlock voids={view.voids} big z={z} />
          {note && <NoteBlock note={note} big z={z} />}
          {mode === 'live' && onSaveNote ? (
            <KitchenNoteEditor key={view.id} note={view.kdsNote || null} saving={noteSaving} onSave={(text) => onSaveNote(view.id, text)} />
          ) : (view.kdsNote && <NoteBlock note={view.kdsNote} big z={z} kitchen />)}
          {view.groups.map(g => (
            <div key={g.course} style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {show.course && <CourseChip label={g.label} accent={accent} font={z.course} big />}
              {g.lines.map(l => (
                <LineRow key={l.index} line={l} big z={z} canTick={canTick} showTick={mode === 'live'} onTick={() => onBumpItem(view.id, l.index)} onRecipe={setRecipeFor} />
              ))}
            </div>
          ))}
        </div>
        {recipeFor && (
          <KdsRecipeCard locationId={getActiveLocationSync()} menuItemId={recipeFor} onClose={() => setRecipeFor(null)} />
        )}

        <div style={{ flex: 'none', padding: '18px 26px', display: 'flex', gap: 12, flexWrap: 'wrap', borderTop: `1px solid ${C.line}`, background: 'rgba(255,255,255,.02)' }}>
          <button type="button" className="kds-ghost" onClick={onClose} style={modalGhost}>Close</button>
          {mode === 'live' && (
            <button type="button" className="kds-ghost" onClick={() => (held ? onResume(view.id) : onHold(view.id))} style={modalGhost}>{held ? 'Resume' : 'Hold'}</button>
          )}
          <div style={{ flex: 1 }} />
          {mode === 'history' ? (
            <button type="button" className="kds-bump-lg" onClick={() => onRecall(view.id)} style={modalBump}>↺ Recall</button>
          ) : (
            <button type="button" className="kds-bump-lg" onClick={() => onBump(view.id)} style={modalBump}>Bump order ✓</button>
          )}
        </div>
      </div>
    </div>
  );
}
