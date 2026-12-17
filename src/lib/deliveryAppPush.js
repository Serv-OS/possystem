// src/lib/deliveryAppPush.js
//
// The one place the app pushes to a delivery app pipe (order status, 86 stock, menu). Callers
// never name a pipe: an order goes back through the pipe it came in on, stock and menu go to
// every pipe the venue is connected to. The routing rule is lib/deliveryAppRouter.js (tested);
// this file only wires it to the Supabase client and the HubRise wrappers (lib/hubrise.js,
// unchanged). Same call() pattern as lib/hubrise.js: supabase.functions.invoke attaches the
// session, the edge function checks access and holds the keys.

import { supabase, getActiveLocationSync } from './supabase';
import {
  hubrisePushStatus, hubrisePushStock, hubriseResyncStock, hubrisePushCatalog,
  isHubriseConnected, isHubriseAutoReceipt,
} from './hubrise';
import { createDeliveryAppPush } from './deliveryAppRouter.js';

async function call(fn, body) {
  const { data, error } = await supabase.functions.invoke(fn, { body });
  if (error) {
    let msg = error.message;
    try { const ctx = await error.context?.json?.(); if (ctx?.error) msg = ctx.error; } catch { /* ignore */ }
    throw new Error(msg || 'request failed');
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

// Stage 4: who shows a `blocked` sentence ("Cancel the order on the Deliveroo tablet."). The store
// registers its toast here once it exists (it imports this file, so it cannot be imported back).
let blockedHandler = null;
export function setDeliveryAppBlockedHandler(fn) { blockedHandler = typeof fn === 'function' ? fn : null; }

const router = createDeliveryAppPush({
  invoke: call,
  hubrise: {
    pushStatus: hubrisePushStatus,
    pushStock: hubrisePushStock,
    resyncStock: hubriseResyncStock,
    pushCatalog: hubrisePushCatalog,
    isConnected: isHubriseConnected,
    isAutoReceipt: isHubriseAutoReceipt,
  },
  storage: {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
  },
  getLocation: getActiveLocationSync,
  onBlocked: (sentence, order, action) => { blockedHandler?.(sentence, order, action); },
});

export const {
  pushOrderStatus, pushStock, resyncStock, pushMenu,
  isDeliveryAppConnected, connectedProviders, isDeliveryAutoReceipt,
  isUrbanpiperConnected, setUrbanpiperConnected, isUrbanpiperAutoReceipt, setUrbanpiperAutoReceipt,
  getUrbanpiperDefaultPrep, setUrbanpiperDefaultPrep, getUrbanpiperPaused, setUrbanpiperPaused,
  applyDeviceStatus, refreshDeviceStatus, startDeviceStatusWatch,
} = router;
