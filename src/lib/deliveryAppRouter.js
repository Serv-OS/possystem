// src/lib/deliveryAppRouter.js
//
// The provider router behind lib/deliveryAppPush.js, kept free of the Supabase client so node
// tests drive it with fakes. It decides WHICH pipe a push goes to; the pipes themselves are the
// HubRise wrappers (lib/hubrise.js, unchanged) and the urbanpiper-* edge functions.
//
//   order status   to the pipe the order came through (deliveryProvider: 'hubrise' for a
//                  HubRise order, customer.provider for a neutral 'delivery_app' order)
//   stock, menu    to every pipe the venue is connected to (a local "connected" flag per
//                  pipe, set by the Back Office card; the reconcile crons resync anyway)
//
// Every push is best effort, exactly like the HubRise pushes were: a failure (a function not
// deployed yet, no signal) rejects or settles quietly and never blocks a sale.

import { deliveryProvider } from '../../supabase/functions/_shared/deliveryApp.js';
import { acceptPrepMinutes, blockedSentence, activePause } from './urbanpiperPos.js';

/** Pipes ServOS can push to. */
export const DELIVERY_PROVIDERS = Object.freeze(['hubrise', 'urbanpiper']);

/** The edge functions of the UrbanPiper pipe. */
export const URBANPIPER_FUNCTIONS = Object.freeze({
  status: 'urbanpiper-order-status',
  stock: 'urbanpiper-stock-push',
  menu: 'urbanpiper-menu-push',
});

/** localStorage keys of the UrbanPiper flags (same shape as the HubRise ones). */
export const urbanpiperConnectedKey = (locId) => `rpos-urbanpiper-connected-${locId}`;
export const urbanpiperAutoReceiptKey = (locId) => `rpos-urbanpiper-autoreceipt-${locId}`;
/** Stage 4: the venue's default prep minutes and its pause, cached from the Back Office card. */
export const urbanpiperPrepKey = (locId) => `rpos-urbanpiper-prep-${locId}`;
export const urbanpiperPausedKey = (locId) => `rpos-urbanpiper-paused-${locId}`;

/** POS 86 changes [{ itemId, is86 }] to the urbanpiper-stock-push shape [{ id, available }]. */
export function upStockChanges(changes) {
  return (Array.isArray(changes) ? changes : [])
    .filter((c) => c && (c.itemId || c.id))
    .map((c) => ({ id: String(c.itemId || c.id), available: c.available != null ? !!c.available : !c.is86 }));
}

/**
 * deps:
 *   invoke(fn, body)   calls an edge function, resolves its data, rejects on an error
 *   hubrise            { pushStatus(loc, ref, action, opts), pushStock(loc, changes),
 *                        resyncStock(loc), pushCatalog(loc), isConnected(loc), isAutoReceipt(loc) }
 *   storage            { get(key), set(key, value) } (localStorage, never throws)
 *   getLocation()      the venue this device is on, used when a caller passes none
 *   onBlocked(sentence, order, action)   Stage 4: the server answered `blocked` (the platform
 *                      cannot take this status from the POS); the app shows the sentence to staff
 */
export function createDeliveryAppPush({ invoke, hubrise, storage, getLocation = () => null, onBlocked = null }) {
  const read = (k) => { try { return storage.get(k); } catch { return null; } };
  const write = (k, v) => { try { storage.set(k, v); } catch { /* ignore */ } };

  const isUrbanpiperConnected = (locId) => !!locId && read(urbanpiperConnectedKey(locId)) === '1';
  const setUrbanpiperConnected = (locId, on) => { if (locId) write(urbanpiperConnectedKey(locId), on ? '1' : '0'); };
  // Default ON, like HubRise: a delivery order normally wants a dispatch receipt.
  const isUrbanpiperAutoReceipt = (locId) => read(urbanpiperAutoReceiptKey(locId)) !== '0';
  const setUrbanpiperAutoReceipt = (locId, on) => { if (locId) write(urbanpiperAutoReceiptKey(locId), on ? '1' : '0'); };
  const getUrbanpiperDefaultPrep = (locId) => {
    const n = Math.round(Number(locId ? read(urbanpiperPrepKey(locId)) : null));
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  const setUrbanpiperDefaultPrep = (locId, mins) => {
    const n = Math.round(Number(mins));
    if (locId) write(urbanpiperPrepKey(locId), Number.isFinite(n) && n > 0 ? String(n) : '');
  };
  // The pause as the Back Office card or the POS control last saw it: { until, platforms } | null.
  const getUrbanpiperPaused = (locId, nowMs = Date.now()) => {
    if (!locId) return null;
    try { return activePause(JSON.parse(read(urbanpiperPausedKey(locId)) || 'null'), nowMs); } catch { return null; }
  };
  const setUrbanpiperPaused = (locId, paused) => {
    if (locId) write(urbanpiperPausedKey(locId), paused ? JSON.stringify({ until: paused.until || null, platforms: paused.platforms || [] }) : '');
  };

  const hubriseConnected = (locId) => { try { return !!hubrise.isConnected(locId); } catch { return false; } };

  /** The pipes this venue is connected to, in a fixed order. */
  function connectedProviders(locId) {
    if (!locId) return [];
    const out = [];
    if (hubriseConnected(locId)) out.push('hubrise');
    if (isUrbanpiperConnected(locId)) out.push('urbanpiper');
    return out;
  }

  const isDeliveryAppConnected = (locId) => connectedProviders(locId).length > 0;

  // One call per connected pipe; each settles on its own so one pipe failing never stops the other.
  const each = (locId, run) => Promise.all(connectedProviders(locId).map((p) =>
    Promise.resolve().then(() => run(p))
      .then((data) => ({ provider: p, ok: true, data }))
      .catch((e) => ({ provider: p, ok: false, error: e?.message || String(e) }))));

  /**
   * Tell the pipe the order came through about a status change.
   * action: accept | prep | ready | collected | reject | cancel
   * opts: passed through to the pipe ({ reason }, { delay_minutes }); opts.locationId picks the
   * venue (else the order's own, else this device's).
   * A HubRise order goes to the HubRise wrapper with exactly the arguments it always had.
   * Resolves null when the order names no pipe ServOS knows.
   */
  function pushOrderStatus(order, action, opts = {}) {
    const { locationId, ...rest } = opts || {};
    const loc = locationId !== undefined ? locationId : (order?.locationId || order?.location_id || getLocation());
    const provider = deliveryProvider(order);
    if (provider === 'hubrise') return hubrise.pushStatus(loc, order.ref, action, rest);
    if (provider === 'urbanpiper') {
      // Stage 4: an Accept carries prep_minutes (the order's estimate or the venue's default, plus
      // the delay pill); delay_minutes rides along so the server can add it when it knows better.
      const body = { ops_location_id: loc, ref: order.ref, action, ...rest };
      if (action === 'accept' && body.prep_minutes == null) {
        const mins = acceptPrepMinutes(order, rest.delay_minutes, getUrbanpiperDefaultPrep(loc));
        if (mins != null) body.prep_minutes = mins;
      }
      return Promise.resolve(invoke(URBANPIPER_FUNCTIONS.status, body)).then((data) => {
        const sentence = blockedSentence(data);
        if (sentence && onBlocked) { try { onBlocked(sentence, order, action); } catch { /* never breaks the push */ } }
        return data;
      });
    }
    return Promise.resolve(null);
  }

  /** 86 changes [{ itemId, is86 }] to every connected pipe. */
  function pushStock(locId, changes) {
    return each(locId, (p) => (p === 'hubrise'
      ? hubrise.pushStock(locId, changes)
      : invoke(URBANPIPER_FUNCTIONS.stock, { ops_location_id: locId, changes: upStockChanges(changes) })));
  }

  /** Full stock resync on every connected pipe. */
  function resyncStock(locId) {
    return each(locId, (p) => (p === 'hubrise'
      ? hubrise.resyncStock(locId)
      : invoke(URBANPIPER_FUNCTIONS.stock, { ops_location_id: locId, full: true })));
  }

  /** Menu push on every connected pipe. */
  function pushMenu(locId) {
    return each(locId, (p) => (p === 'hubrise'
      ? hubrise.pushCatalog(locId)
      : invoke(URBANPIPER_FUNCTIONS.menu, { ops_location_id: locId })));
  }

  /** The venue's "print a customer receipt for delivery orders" setting for this order's pipe. */
  function isDeliveryAutoReceipt(order, locId) {
    const provider = deliveryProvider(order);
    if (provider === 'hubrise') return hubrise.isAutoReceipt(locId);
    if (provider === 'urbanpiper') return isUrbanpiperAutoReceipt(locId);
    return false;
  }

  return {
    pushOrderStatus, pushStock, resyncStock, pushMenu,
    isDeliveryAppConnected, connectedProviders, isDeliveryAutoReceipt,
    isUrbanpiperConnected, setUrbanpiperConnected, isUrbanpiperAutoReceipt, setUrbanpiperAutoReceipt,
    getUrbanpiperDefaultPrep, setUrbanpiperDefaultPrep, getUrbanpiperPaused, setUrbanpiperPaused,
  };
}
