// src/lib/aiAlerts.js (5.12.234, AI Manager release 2)
//
// Turn AI alerts on or off for THIS phone or computer. Separate from team chat notifications
// (pushRegister.js): its own saved flag, so turning one on never makes the other look on.
//   * Manager app (iOS): the native shell asks iOS and hands back the APNs token (the same bridge
//     team chat uses: window.RposPush.register, window.__rposPushToken).
//   * A browser (Back Office, the Owner app opened in a browser, Android): Web Push through
//     public/sw.js with our VAPID key.
//   * The Owner iOS app has no notifications yet (needs its next build): 'none', and the screen says so.
// The server keeps the rules (ai-actions alerts_*, ai-notify). Only ever started by a tap.

import { VAPID_PUBLIC_KEY } from './pushConfig.js';

const FLAG = 'sv-ai-alerts';   // { level, token } for this device

export const ALERT_CHOICES = Object.freeze([
  { level: 'all', label: 'Everything that needs me', sub: 'One alert, at most every 15 minutes, while the venue is open.' },
  { level: 'urgent', label: 'Only urgent things', sub: 'Printers, network and card readers. Any time.' },
]);

function keyBytes(b64u) {
  const s = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(s + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

/** 'ios' (native shell), 'web' or 'none'. */
export function alertKind(w = typeof window !== 'undefined' ? window : {}) {
  if (w.RposPush && typeof w.RposPush.register === 'function') return 'ios';
  if (w.navigator?.serviceWorker && 'PushManager' in w && 'Notification' in w) return 'web';
  return 'none';
}

export function savedAlerts(store = typeof localStorage !== 'undefined' ? localStorage : null) {
  try { const v = JSON.parse(store?.getItem(FLAG) || 'null'); return v && v.token ? v : null; } catch { return null; }
}
function save(v) { try { if (v) localStorage.setItem(FLAG, JSON.stringify(v)); else localStorage.removeItem(FLAG); } catch { /* private mode */ } }

/** The address an alert opens: this screen (path and mode only). */
export function openUrlHere(loc = typeof location !== 'undefined' ? location : null) {
  if (!loc) return '/';
  const mode = new URLSearchParams(loc.search || '').get('mode');
  return mode && /^[\w-]{1,30}$/.test(mode) ? `/?mode=${mode}` : '/';
}

/** Get this device's token, asking for permission. { ok, platform, token?, subscription?, environment? } */
async function deviceToken(kind) {
  if (kind === 'ios') {
    return new Promise((resolve) => {
      const done = (r) => { clearTimeout(t); window.__rposPushToken = undefined; resolve(r); };
      const t = setTimeout(() => done({ ok: false, message: 'Notifications did not answer. Try again.' }), 60000);
      window.__rposPushToken = (res) => {
        if (!res || res.error || !res.token) { done({ ok: false, message: res?.error === 'denied' ? 'Notifications are off for this app in Settings.' : 'Notifications could not be turned on.' }); return; }
        window.RposPush.permission = 'granted';
        done({ ok: true, platform: 'apns', token: res.token, environment: res.environment === 'sandbox' ? 'sandbox' : 'production' });
      };
      window.RposPush.register();
    });
  }
  if (kind !== 'web') return { ok: false, message: 'This app cannot show alerts yet.' };
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') return { ok: false, message: 'Notifications are blocked. Allow them in the browser settings, then try again.' };
  const reg = (await navigator.serviceWorker.getRegistration()) || (await navigator.serviceWorker.register('/sw.js', { scope: '/' }));
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(VAPID_PUBLIC_KEY) });
  const json = sub.toJSON();
  return { ok: true, platform: 'webpush', token: json.endpoint, subscription: json };
}

async function callAi(invoke, body) {
  try {
    const { data, error } = await invoke('ai-actions', { body });
    if (error) {
      let msg = '';
      try { msg = (await error.context?.json?.())?.error || ''; } catch { /* no body */ }
      return { ok: false, message: msg || 'Could not reach ServOS. Try again.' };
    }
    return data?.ok ? { ok: true, ...data } : { ok: false, message: data?.error || 'Could not reach ServOS. Try again.' };
  } catch {
    return { ok: false, message: 'Could not reach ServOS. Try again.' };
  }
}

/** Turn alerts on (or change the level). ctx: { opsLocationId?, pin? } for the Manager app. */
export async function turnOnAlerts(invoke, level, ctx = {}) {
  const kind = alertKind();
  const t = await deviceToken(kind);
  if (!t.ok) return t;
  const r = await callAi(invoke, {
    action: 'alerts_set', level, platform: t.platform, token: t.token, subscription: t.subscription, environment: t.environment,
    open_url: openUrlHere(), ...(ctx.opsLocationId ? { ops_location_id: ctx.opsLocationId } : {}), ...(ctx.pin ? { pin: ctx.pin } : {}),
  });
  if (r.ok) save({ level, token: t.token });
  return r;
}

export async function turnOffAlerts(invoke, ctx = {}) {
  const s = savedAlerts();
  if (!s) return { ok: true };
  const r = await callAi(invoke, { action: 'alerts_off', token: s.token, ...(ctx.opsLocationId ? { ops_location_id: ctx.opsLocationId } : {}), ...(ctx.pin ? { pin: ctx.pin } : {}) });
  if (r.ok) save(null);
  return r;
}

/** Is this device really on at the server? Clears the saved flag when the server forgot it. */
export async function checkAlerts(invoke, ctx = {}) {
  const s = savedAlerts();
  if (!s) return { ok: true, on: false, level: null };
  const r = await callAi(invoke, { action: 'alerts_get', token: s.token, ...(ctx.opsLocationId ? { ops_location_id: ctx.opsLocationId } : {}), ...(ctx.pin ? { pin: ctx.pin } : {}) });
  if (r.ok && !r.on && !r.needs_update) save(null);
  return r.ok ? { ok: true, on: !!r.on, level: r.level, needsUpdate: !!r.needs_update } : { ok: true, on: true, level: s.level };
}
