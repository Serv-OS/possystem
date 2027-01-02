// supabase/functions/_shared/unifiClassic.ts
//
// 5.12.226 (Device doctor): read, and on a manager's Yes write, a venue's UniFi network through the
// CLASSIC Network API, by the path proven for guest WiFi (_shared/unifi.ts, connector branch):
// https://api.ui.com/v1/connector/consoles/<id>/proxy/network/api/s/<site>/... with the venue's
// Site Manager key in the X-API-KEY header (wifi_unifi_bindings.api_key_enc, decrypted here, never
// logged, never returned).
//
// api.ui.com is flaky (an intermittent 500 "failed to proxy request"): every call has a timeout and
// is tried up to 3 times, spaced out. A refusal (401, 403, 404) is not tried again. Nothing here
// throws: a failure comes back as { ok: false, error } so one venue never stops the others.
//
// Only bindings with auth_method 'unifi_local_api' (a key) are used. The older local admin and
// cloud account methods are not (they need a log in per call); those venues get plain notes.

import { decryptSecret } from './wifi-crypto.ts';
import { classicRoot, siteOf, unifiPath, readUnifiReply, isRetryableStatus, clientOf, netDeviceOf, knownClientOf, HISTORY_HOURS } from './deviceDoctor.js';

export type UnifiReply = { ok: true; data: any[] } | { ok: false; error: string };
export type UnifiApi = {
  site: string;
  get: (what: string, mac?: string | null) => Promise<UnifiReply>;
  put: (what: string, id: string, body: unknown) => Promise<UnifiReply>;
};

const CALL_TIMEOUT_MS = 12000;
const TRIES = 3;
const SPACING_MS = [0, 1500, 4000];
const sleep = (n: number) => new Promise((r) => setTimeout(r, n));

/** The binding columns the doctor reads (never the admin or cloud secrets). */
export const BINDING_COLS = 'location_id, auth_method, controller_url, site_id, api_key_enc';

/** Can the doctor use this binding? */
export function usableBinding(b: any): boolean {
  return !!b && b.auth_method === 'unifi_local_api' && !!b.api_key_enc && !!classicRoot(b.controller_url);
}

/** A classic API client for one venue's binding, or null when it cannot be used. */
export async function unifiFor(b: any): Promise<UnifiApi | null> {
  if (!usableBinding(b)) return null;
  const apiKey = await decryptSecret(b.api_key_enc);
  if (!apiKey) return null;
  const root = classicRoot(b.controller_url) as string;
  const site = siteOf(b);
  const headers = { 'X-API-KEY': apiKey, Accept: 'application/json' };

  async function call(method: 'GET' | 'PUT', path: string | null, body?: unknown): Promise<UnifiReply> {
    if (!path) return { ok: false, error: 'not a hardware address' };
    let last: UnifiReply = { ok: false, error: 'UniFi did not answer' };
    // A PUT sets a value (idempotent), so it may be tried again too, but fewer times.
    const tries = method === 'GET' ? TRIES : 2;
    for (let i = 0; i < tries; i += 1) {
      if (SPACING_MS[i]) await sleep(SPACING_MS[i]);
      let status = 0;
      try {
        const res = await fetch(`${root}${path}`, {
          method,
          signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
          headers: method === 'PUT' ? { ...headers, 'Content-Type': 'application/json' } : headers,
          ...(method === 'PUT' ? { body: JSON.stringify(body ?? {}) } : {}),
        });
        status = res.status;
        const text = await res.text().catch(() => '');
        last = readUnifiReply(status, text) as UnifiReply;
        if (last.ok) return last;
      } catch (e) {
        last = { ok: false, error: `UniFi could not be reached (${String((e as Error)?.name || 'error')})` };
      }
      if (!isRetryableStatus(status)) return last;
    }
    return last;
  }

  return {
    site,
    get: (what, mac = null) => call('GET', unifiPath(site, what, mac)),
    put: (what, id, body) => call('PUT', /^[0-9a-f]{24}$/i.test(String(id)) ? `${unifiPath(site, what)}/${id}` : null, body),
  };
}

/** Connected clients (stat/sta), shaped. */
export async function readClients(api: UnifiApi): Promise<{ ok: true; clients: any[] } | { ok: false; error: string }> {
  const r = await api.get('stat/sta');
  if (!r.ok) return r;
  return { ok: true, clients: r.data.map(clientOf).filter(Boolean) };
}

/**
 * 5.12.358: clients UniFi has known over the last HISTORY_HOURS, connected or not (stat/alluser),
 * with the address each last had. Read only to find a printer that went away before its hardware
 * address was learned.
 */
export async function readKnownHistory(api: UnifiApi): Promise<{ ok: true; clients: any[] } | { ok: false; error: string }> {
  const r = await api.get(`stat/alluser?type=all&conn=all&within=${HISTORY_HOURS}`);
  if (!r.ok) return r;
  return { ok: true, clients: r.data.map(knownClientOf).filter(Boolean) };
}

/** Access points, switches and gateways (stat/device), shaped. */
export async function readNetDevices(api: UnifiApi): Promise<{ ok: true; devices: any[] } | { ok: false; error: string }> {
  const r = await api.get('stat/device');
  if (!r.ok) return r;
  return { ok: true, devices: r.data.map(netDeviceOf).filter(Boolean) };
}

/** One connected client by MAC (stat/sta/<mac>): null when it is not connected. */
export async function readClient(api: UnifiApi, mac: string): Promise<{ ok: true; client: any | null } | { ok: false; error: string }> {
  const r = await api.get('stat/sta', mac);
  if (!r.ok) {
    // An unknown MAC answers rc error "api.err.UnknownStation" on some versions: not connected.
    if (/UnknownStation|UnknownUser|NoSuchObject/i.test(r.error)) return { ok: true, client: null };
    return r;
  }
  return { ok: true, client: r.data.map(clientOf).find(Boolean) || null };
}

/** One known client by MAC (stat/user/<mac>, which carries _id, use_fixedip, fixed_ip, network_id). */
export async function readKnownClient(api: UnifiApi, mac: string): Promise<{ ok: true; user: any | null } | { ok: false; error: string }> {
  const r = await api.get('stat/user', mac);
  if (!r.ok) {
    if (/UnknownStation|UnknownUser|NoSuchObject/i.test(r.error)) return { ok: true, user: null };
    return r;
  }
  const u = r.data[0] || null;
  return { ok: true, user: u ? { _id: u._id ? String(u._id) : null, use_fixedip: u.use_fixedip === true, fixed_ip: u.fixed_ip || null, network_id: u.network_id || null } : null };
}
