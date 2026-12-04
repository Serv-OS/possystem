// src/lib/useBillingNotice.js: the overdue invoice warning and pause for one site (rules in lib/billingNotice.js).
//
// One read of location_billing_notice per site every 30 minutes, shared by every screen on this
// device (the answer and any read in flight are kept per site), again when the app comes back
// to the front (at most every 5 minutes). Fails silently: any error, a missing database
// function, no answer within 15 seconds, or no site = no warning and no pause.
//
// 5.12.218 (billing lock parts 2 and 3): while the database says paused, the read runs every
// 60 seconds and on coming to the front (at most every 10 seconds), so paying lets go within a
// minute. This app's pause memory per site (lib/billingNotice.js stepSession) is kept here, so a
// screen that has been running never pauses in the middle of service: it waits for the site's
// next trading day start.
import { useEffect, useRef, useState } from 'react';
import { supabase, isMock } from './supabase';
import { getVenueClock } from './locationTime';
import {
  cleanNotice, cacheFresh, stepSession, pauseView,
  CACHE_MS, FOCUS_MIN_MS, FETCH_TIMEOUT_MS, PAUSED_POLL_MS, PAUSED_FOCUS_MIN_MS,
} from './billingNotice';

const cache = new Map();     // locationId -> { at, notice }
const inFlight = new Map();  // locationId -> Promise<notice|null>
const sessions = new Map();  // locationId -> { sawRunning, pauseFrom } (this app open only)
const clocks = new Map();    // locationId -> { timezone, businessDayStart } | null
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function clockFor(locationId) {
  if (clocks.has(locationId)) return clocks.get(locationId);
  let c = null;
  try { c = await getVenueClock(locationId); } catch { c = null; }
  clocks.set(locationId, c);
  return c;
}

function lastGood(locationId) {
  const hit = cache.get(locationId);
  return cacheFresh(hit, Date.now(), CACHE_MS) ? hit.notice : null;
}

function readNotice(locationId) {
  if (inFlight.has(locationId)) return inFlight.get(locationId);
  const p = (async () => {
    let timer;
    try {
      const call = Promise.resolve().then(() => supabase.rpc('location_billing_notice', { p_location_id: locationId }));
      const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ data: null, error: 'timeout' }), FETCH_TIMEOUT_MS); });
      const { data, error } = (await Promise.race([call, timeout])) || {};
      // A failed read keeps nothing: the next look tries again. Until then the last good answer
      // stands for up to 30 minutes (so a network blip does not flick a paused screen on and
      // off), then nothing shows (fail open).
      if (error) return lastGood(locationId);
      const notice = cleanNotice(data);
      // Only a good answer moves the pause memory. The clock is read once, and only when paused.
      const clock = notice?.paused ? await clockFor(locationId) : null;
      sessions.set(locationId, stepSession(sessions.get(locationId) || null, notice, Date.now(), clock));
      cache.set(locationId, { at: Date.now(), notice });
      return notice;
    } catch {
      return lastGood(locationId);
    } finally {
      clearTimeout(timer);
      inFlight.delete(locationId);
    }
  })();
  inFlight.set(locationId, p);
  return p;
}

const NONE = Object.freeze({ notice: null, paused: false, waiting: false });
const sameView = (a, b) => a.notice === b.notice && a.paused === b.paused && a.waiting === b.waiting;

/**
 * { notice, paused, waiting, thanked } for one site.
 *   paused   this screen shows the pause now
 *   waiting  paused in the database, this screen waits for the next trading day start
 *   thanked  true for 8 seconds after a pause on this screen lets go
 */
export function useBillingPause(locationId) {
  const ok = !isMock && typeof locationId === 'string' && UUID.test(locationId);
  const view = (n) => (n ? { notice: n, ...pauseView(n, sessions.get(locationId), Date.now()) } : NONE);
  const [state, setState] = useState(() => (ok ? view(cache.get(locationId)?.notice || null) : NONE));
  const [thanked, setThanked] = useState(false);
  const wasPaused = useRef(false);
  const fast = ok && !!state.notice?.paused;

  useEffect(() => {
    if (!ok) { setState(NONE); return undefined; }
    let alive = true;
    let lastTry = 0;
    const show = (n) => {
      if (!alive) return;
      const next = view(n);
      setState((prev) => (sameView(prev, next) ? prev : next));
    };
    const load = (maxAge) => {
      const hit = cache.get(locationId);
      if (cacheFresh(hit, Date.now(), maxAge)) { show(hit.notice); return; }
      lastTry = Date.now();
      readNotice(locationId).then(show, () => show(null));
    };
    const every = fast ? PAUSED_POLL_MS : CACHE_MS;
    const focusGap = fast ? PAUSED_FOCUS_MIN_MS : FOCUS_MIN_MS;
    load(every);
    const iv = setInterval(() => load(every), every);
    const onFront = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      if (Date.now() - lastTry < focusGap) return;
      load(focusGap);
    };
    window.addEventListener('focus', onFront);
    document.addEventListener('visibilitychange', onFront);
    return () => {
      alive = false;
      clearInterval(iv);
      window.removeEventListener('focus', onFront);
      document.removeEventListener('visibilitychange', onFront);
    };
  }, [ok, locationId, fast]); // eslint-disable-line react-hooks/exhaustive-deps

  // Paid: the pause lets go at once, with a thank you.
  const thankTimer = useRef(null);
  useEffect(() => () => clearTimeout(thankTimer.current), []);
  useEffect(() => {
    if (state.paused) { wasPaused.current = true; return; }
    if (!wasPaused.current || state.notice?.paused) return;
    wasPaused.current = false;
    // Only a good answer saying "not paused" thanks anyone (never a failed read).
    if (sessions.get(locationId)?.pauseFrom != null) return;
    setThanked(true);
    clearTimeout(thankTimer.current);
    thankTimer.current = setTimeout(() => setThanked(false), 8000);
  }, [state.paused, state.notice]);

  return ok ? { ...state, thanked } : { ...NONE, thanked: false };
}

/** The warning only (part 1 callers). */
export function useBillingNotice(locationId) {
  return useBillingPause(locationId).notice;
}
