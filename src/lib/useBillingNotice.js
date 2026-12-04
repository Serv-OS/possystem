// src/lib/useBillingNotice.js: the overdue invoice warning for one site (rules in lib/billingNotice.js).
//
// One read of location_billing_notice per site every 30 minutes, shared by every screen on this
// device (the answer and any read in flight are kept per site), again when the app comes back
// to the front (at most every 5 minutes). Fails silently: any error, a missing database
// function, no answer within 15 seconds, or no site = no warning.
import { useEffect, useState } from 'react';
import { supabase, isMock } from './supabase';
import { cleanNotice, cacheFresh, CACHE_MS, FOCUS_MIN_MS, FETCH_TIMEOUT_MS } from './billingNotice';

const cache = new Map();     // locationId -> { at, notice }
const inFlight = new Map();  // locationId -> Promise<notice|null>
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function readNotice(locationId) {
  if (inFlight.has(locationId)) return inFlight.get(locationId);
  const p = (async () => {
    let timer;
    try {
      const call = Promise.resolve().then(() => supabase.rpc('location_billing_notice', { p_location_id: locationId }));
      const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ data: null, error: 'timeout' }), FETCH_TIMEOUT_MS); });
      const { data, error } = (await Promise.race([call, timeout])) || {};
      // A failed read keeps nothing: the next look tries again, and until then nothing shows.
      if (error) return null;
      const notice = cleanNotice(data);
      cache.set(locationId, { at: Date.now(), notice });
      return notice;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      inFlight.delete(locationId);
    }
  })();
  inFlight.set(locationId, p);
  return p;
}

export function useBillingNotice(locationId) {
  const ok = !isMock && typeof locationId === 'string' && UUID.test(locationId);
  const [notice, setNotice] = useState(() => (ok ? cache.get(locationId)?.notice || null : null));

  useEffect(() => {
    if (!ok) { setNotice(null); return undefined; }
    let alive = true;
    let lastTry = 0;
    const load = (maxAge) => {
      const hit = cache.get(locationId);
      if (cacheFresh(hit, Date.now(), maxAge)) { setNotice(hit.notice); return; }
      lastTry = Date.now();
      readNotice(locationId).then((n) => { if (alive) setNotice(n); }, () => { if (alive) setNotice(null); });
    };
    load(CACHE_MS);
    const iv = setInterval(() => load(CACHE_MS), CACHE_MS);
    const onFront = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (Date.now() - lastTry < FOCUS_MIN_MS) return;
      load(FOCUS_MIN_MS);
    };
    window.addEventListener('focus', onFront);
    document.addEventListener('visibilitychange', onFront);
    return () => {
      alive = false;
      clearInterval(iv);
      window.removeEventListener('focus', onFront);
      document.removeEventListener('visibilitychange', onFront);
    };
  }, [ok, locationId]);

  return ok ? notice : null;
}
