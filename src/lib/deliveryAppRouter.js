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
  connect: 'urbanpiper-connect',
});

/** How often a POS reads its site's UrbanPiper settings again (device_status). */
export const DEVICE_STATUS_EVERY_MS = 10 * 60_000;

/** A stock or menu answer that says this site is not connected (any more). */
export function saysNotConnected(answer) {
  if (!answer) return false;
  if (answer.skipped === 'not connected') return true;
  const msg = String(answer.error || answer.message || '');
  return /Connect this site to UrbanPiper first/i.test(msg);
}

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
      // A failure (502 "UrbanPiper did not take the change. ServOS will send it again.") rejects and
      // the callers settle it quietly: the server retries it, staff have nothing to do.
      return Promise.resolve(invoke(URBANPIPER_FUNCTIONS.status, body)).then((data) => {
        const sentence = blockedSentence(data);
        if (sentence && onBlocked) { try { onBlocked(sentence, order, action); } catch { /* never breaks the push */ } }
        return data;
      });
    }
    return Promise.resolve(null);
  }

  // ── device_status: what every POS of the site needs, without the Back Office card ──
  /** Sets the caches from a device_status answer { connected, auto_print_receipt, default_prep_minutes, paused }. */
  function applyDeviceStatus(locId, r) {
    if (!locId || !r || typeof r.connected !== 'boolean') return false;
    setUrbanpiperConnected(locId, r.connected);
    if (r.connected) {
      setUrbanpiperAutoReceipt(locId, r.auto_print_receipt !== false);
      setUrbanpiperDefaultPrep(locId, r.default_prep_minutes);
      setUrbanpiperPaused(locId, r.paused || null);
    } else {
      setUrbanpiperPaused(locId, null);
    }
    return true;
  }
  /** Reads device_status and sets the caches. Quietly null when the function is missing or refuses. */
  function refreshDeviceStatus(locId) {
    if (!locId) return Promise.resolve(null);
    return Promise.resolve()
      .then(() => invoke(URBANPIPER_FUNCTIONS.connect, { action: 'device_status', ops_location_id: locId }))
      .then((r) => (r && r.ok !== false && applyDeviceStatus(locId, r) ? r : null))
      .catch(() => null);
  }
  /** On POS start: read now, then every 10 minutes. Returns stop(). */
  function startDeviceStatusWatch(locId, { every = DEVICE_STATUS_EVERY_MS, timers = { setInterval, clearInterval } } = {}) {
    if (!locId) return () => {};
    refreshDeviceStatus(locId);
    const id = timers.setInterval(() => { refreshDeviceStatus(locId); }, every);
    return () => timers.clearInterval(id);
  }
  // A push that answers "not connected" reads device_status again (the caches may be stale).
  const watchAnswer = (locId) => (data) => { if (saysNotConnected(data)) refreshDeviceStatus(locId); return data; };
  const watchError = (locId) => (e) => { if (saysNotConnected({ error: e?.message })) refreshDeviceStatus(locId); throw e; };

  /** 86 changes [{ itemId, is86 }] to every connected pipe. */
  function pushStock(locId, changes) {
    return each(locId, (p) => (p === 'hubrise'
      ? hubrise.pushStock(locId, changes)
      : Promise.resolve(invoke(URBANPIPER_FUNCTIONS.stock, { ops_location_id: locId, changes: upStockChanges(changes) })).then(watchAnswer(locId), watchError(locId))));
  }

  /** Full stock resync on every connected pipe. */
  function resyncStock(locId) {
    return each(locId, (p) => (p === 'hubrise'
      ? hubrise.resyncStock(locId)
      : Promise.resolve(invoke(URBANPIPER_FUNCTIONS.stock, { ops_location_id: locId, full: true })).then(watchAnswer(locId), watchError(locId))));
  }

  /** Menu push on every connected pipe. */
  function pushMenu(locId) {
    return each(locId, (p) => (p === 'hubrise'
      ? hubrise.pushCatalog(locId)
      : Promise.resolve(invoke(URBANPIPER_FUNCTIONS.menu, { ops_location_id: locId })).then(watchAnswer(locId), watchError(locId))));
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
    applyDeviceStatus, refreshDeviceStatus, startDeviceStatusWatch,
  };
}
