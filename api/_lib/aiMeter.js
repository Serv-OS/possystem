// api/_lib/aiMeter.js
//
// 5.12.222 (AI Wave 1): the AI spend meter for the Vercel AI routes. Each route swaps `fetch` for
// aiFetch({ feature, locationId, userId }) and keeps the rest of its code: every call to Anthropic
// is booked at its worst cost before it is made (refused when the company or ServOS limit is
// reached) and settled with its real cost after. The rules are in
// supabase/functions/_shared/aiSpend.js; the booking is done by the ai-ledger edge function, which
// holds the service key (these routes never do), reached with the shared AI_LEDGER_SECRET.
//
// Until AI_LEDGER_SECRET is set on Vercel the routes run exactly as before (unmetered), so this can
// go live before the secret is in place; the release sets it straight after.

import { meteredFetch } from '../../supabase/functions/_shared/aiSpend.js';
import { supabaseEnv } from '../_userAuth.js';

const LEDGER_TIMEOUT_MS = 8000;

async function ledger(env, fetchImpl, payload) {
  const { url } = supabaseEnv(env);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), LEDGER_TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${url}/functions/v1/ai-ledger`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-ai-ledger-secret': env.AI_LEDGER_SECRET },
      body: JSON.stringify(payload),
      signal: ctl.signal,
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new Error(`ai-ledger ${res.status}`);
    return body;
  } finally {
    clearTimeout(t);
  }
}

/** Is the meter switched on for this deployment? */
export const meterOn = (env = process.env) => !!(env.AI_LEDGER_SECRET && supabaseEnv(env).url);

/**
 * A fetch for one feature at one venue.
 *   feature     a key of FEATURES in aiSpend.js
 *   locationId  the venue the call is for (the company is found from it)
 *   userId      who asked (kept on the usage row)
 */
export function aiFetch({ feature, locationId, userId = null, env = process.env, fetchImpl = fetch }) {
  if (!meterOn(env)) return fetchImpl;
  return meteredFetch({
    feature,
    fetchImpl,
    reserve: async ({ model, worstUsd }) => {
      const r = await ledger(env, fetchImpl, { action: 'reserve', location_id: locationId || null, user_id: userId || null, feature, model, worst_usd: worstUsd });
      return r && r.ok ? { ok: true, id: r.id, apiKey: r.api_key || '' } : { ok: false, reason: r?.reason || 'unreachable', words: r?.words };
    },
    settle: ({ id, model, usage, costUsd, ok }) => ledger(env, fetchImpl, { action: 'settle', id, ok, model, usage, cost_usd: costUsd }).catch(() => {}),
  });
}

/** The venue a call is for: the one named, else the first the login reaches. */
export function venueFor(named, who) {
  const v = named ? String(named) : '';
  if (/^[0-9a-f-]{36}$/i.test(v)) return v;
  return Array.isArray(who?.reached) && who.reached.length ? String(who.reached[0]) : null;
}
