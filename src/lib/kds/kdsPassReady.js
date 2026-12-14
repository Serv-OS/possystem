// src/lib/kds/kdsPassReady.js
//
// The pass (expediter) screen, 14 Dec 2026. Hot Chick & Twisted Burger: two kitchen screens and
// one Expedite screen that takes every category. Peter: "when the orders are bumped from kitchen
// they stay on the expedite screen until bumped there ... when bumped from another screen it
// crosses through the item so the expediter can see when that item is ready".
//
// What was already true: every screen has its OWN ticket for an order (one kds_tickets row per
// production centre), and a bump only closes that screen's row. So an order stays on the pass
// until the pass bumps it, and "ready" (kdsAutoStatus) waits for the pass too.
// What this adds: the pass can see what the kitchen has finished. A line is crossed out on the
// pass when the same line of the SAME ORDER is finished on another screen: its ticket was bumped
// there, or the line was ticked there.
//
// ⚠ A line's `uid` is only unique inside its order ("i1", "i2", "i3": read on live, 14 Dec 2026).
// Two orders on the board both hold an "i1", so the order is matched first (isSameOrder: the
// order ref, else the same label sent in the same moment) and the uid second.
//
// Display only. The mark (_ready) is put on the card's VIEW, never on the board's rows, so it can
// never reach a save. Pure: no React, no Supabase.

import { isSameOrder } from './kdsOrderNote.js';

/**
 * Is this screen a pass? True when its production centre is set as "Expo / Pass" in Print routing.
 * No switch on the screen (Peter, 14 Dec 2026: "if it works the way we say why do we need a
 * setting"). It is tied to the centre type and not on for every screen because four live Coffee
 * Boy sites run two kitchen screens that share categories, and their cards must not change.
 *   routing  the pushed print routing ({ centres: [{ id, type }] })
 */
export const PASS_CENTRE_TYPE = 'expo';
export function isPassCentre(centreId, routing) {
  if (!centreId) return false;
  const centres = Array.isArray(routing?.centres) ? routing.centres : [];
  return centres.some((c) => c && c.id === centreId && c.type === PASS_CENTRE_TYPE);
}

/** How often the pass asks what the other screens have finished, and how far back it looks. */
export const PASS_POLL_MS = 4000;
export const PASS_WINDOW_SLACK_MS = 2 * 60 * 1000;

const linesOf = (ticket) => (Array.isArray(ticket?.items) ? ticket.items.filter(Boolean) : []);

/**
 * The line uids of MY ticket's order that are finished on another screen.
 *   mine    a mapped ticket of this screen ({ id, centreId, table, sentAt, meta, items })
 *   others  mapped tickets of the other screens (any orders)
 * A bumped ticket finishes every line on it; an open ticket only the lines ticked there.
 * Voided lines and lines with no uid never count. A ticket of my own centre never counts.
 */
export function readyUidsFor(mine, others) {
  const out = new Set();
  if (!mine) return out;
  for (const o of Array.isArray(others) ? others : []) {
    if (!o || o.id === mine.id) continue;
    if (mine.centreId && o.centreId === mine.centreId) continue;
    if (!isSameOrder(mine, o)) continue;
    const wholeTicket = o.status === 'bumped';
    for (const it of linesOf(o)) {
      if (!it.uid || it.voided) continue;
      if (wholeTicket || it._bumped === true) out.add(String(it.uid));
    }
  }
  return out;
}

/**
 * My ticket as the CARD should draw it: `_ready: true` on each line finished elsewhere.
 * Returns the same ticket when no line is ready, so the board's own rows are never changed.
 */
export function withReadyLines(mine, others) {
  const ready = readyUidsFor(mine, others);
  if (!ready.size) return mine;
  return {
    ...mine,
    items: linesOf(mine).map((i) => (i.uid && !i.voided && ready.has(String(i.uid)) ? { ...i, _ready: true } : i)),
  };
}

/** The oldest ticket on my board, less a little: tickets sent before it cannot be its order. */
export function passWindowStartIso(rows, slackMs = PASS_WINDOW_SLACK_MS) {
  const times = (Array.isArray(rows) ? rows : []).map((r) => Number(r?.sentAt)).filter((n) => Number.isFinite(n) && n > 0);
  if (!times.length) return null;
  return new Date(Math.min(...times) - slackMs).toISOString();
}

/** What the other screens have finished, as one string: the screen repaints only when it changes. */
export function passSignature(others) {
  return (Array.isArray(others) ? others : []).filter(Boolean)
    .map((o) => `${o.id}:${o.status === 'bumped' ? 'B' : linesOf(o).map((i) => (i._bumped === true ? '1' : '0')).join('')}`)
    .sort().join('|');
}
