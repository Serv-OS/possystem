/**
 * stock/siteScopeLoad.js: reads the stock site scope once, after the Back Office profile lands
 * (v5.11.89, multi site stock Drop 1, map 3.2).
 *
 * One call to stock_site_scope(p_location_id) for the signed in venue. A database without the
 * function (before Drop 0a), a refusal, or two asks with an error or no answer within 6 s answer the one site
 * scope of the signed in venue (failed true): the Back Office falls back to today's screens, and
 * never to a wider view.
 */

import { supabase as defaultClient, isMock } from '../supabase';
import { oneSiteScope, scopeFromRpc } from './siteScope.js';

/** One ask: { data, error }, never a throw; no answer within timeoutMs is an error. */
async function askOnce(client, locationId, timeoutMs) {
  let timer = null;
  const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ data: null, error: { message: 'timeout' } }), timeoutMs); });
  try {
    return (await Promise.race([Promise.resolve(client.rpc('stock_site_scope', { p_location_id: locationId })), late])) || { data: null, error: { message: 'no answer' } };
  } catch (e) {
    return { data: null, error: e };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** A refusal or a missing function says the same thing twice; anything else (slow, dropped) is worth a second ask. */
const worthAgain = (error) => !['42501', 'PGRST202', '42883'].includes(String(error?.code || ''));

export async function fetchStockSiteScope(locationId, { client = defaultClient, timeoutMs = 6000 } = {}) {
  if (!locationId || locationId === 'loc-demo' || !client || typeof client.rpc !== 'function') return oneSiteScope(locationId || null);
  if (client === defaultClient && isMock) return oneSiteScope(locationId, { failed: false });
  let res = await askOnce(client, locationId, timeoutMs);
  // 5.12.318: which screens a company gets hangs on this answer, so a slow moment is asked once more
  if (res.error && worthAgain(res.error)) res = await askOnce(client, locationId, timeoutMs);
  if (res.error) {
    console.warn('[stock] site scope not read, showing the older screens:', res.error?.message || res.error);
    return oneSiteScope(locationId);
  }
  return scopeFromRpc(res.data, locationId);
}
