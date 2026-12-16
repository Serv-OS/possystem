// src/lib/askAi.js
//
// 5.12.224: the phone apps' AI assistant (Owner app and Manager app). The model and its tools run
// on the server (edge function ai-assistant); this sends the conversation and shows the reply.
// The call is raced against a timer: on a phone that has been asleep a call can hang for good
// (the Owner app's 27 Sep 2026 fault), and the screen must say so rather than spin.
// No supabase import here: the caller hands in `invoke`, so node --test can drive it.

import { withTimeout, TimeoutError } from './withTimeout.js';
import { pinWords } from './manager/pinWords.js';

/** A question can take several reads on the server, so it is given longer than a snapshot. */
export const ASK_AI_TIMEOUT_MS = 45000;
/** 5.12.256: Back Office questions can chain more reads (menu, then a change): given longer. */
export const ASK_AI_OFFICE_TIMEOUT_MS = 90000;
export const ASK_AI_UNREACHABLE = 'Could not reach ServOS. Try again.';

/** The server's own words for a refusal (the AI allowance, a wrong PIN), else the transport's. */
async function errorWords(error, data) {
  if (data?.error) return pinWords(String(data.error));
  try {
    const body = await error?.context?.json?.();
    if (body?.error) return pinWords(String(typeof body.error === 'string' ? body.error : body.error?.message || ''));
  } catch { /* not JSON */ }
  return error?.message || 'The assistant could not answer just now. Try again.';
}

/**
 * Ask the assistant.
 * @param {(name: string, opts: { body: object }) => Promise<{ data?: any, error?: any }>} invoke
 *        supabase.functions.invoke, bound
 * @param {{ messages: { role: 'user' | 'assistant', content: string }[], opsLocationId?: string | null, pin?: string | null }} a
 *        a.surface 'office' (5.12.256): Back Office. The server may then answer `proposals`, changes
 *        the screen must show with Confirm and make itself; a phone app never sends it.
 * @returns {Promise<{ ok: true, reply: string, proposals: { name: string, input: object }[] } | { ok: false, error: string }>}
 */
export async function askAi(invoke, { messages, opsLocationId = null, pin = null, surface = null }, ms = surface === 'office' ? ASK_AI_OFFICE_TIMEOUT_MS : ASK_AI_TIMEOUT_MS) {
  if (typeof invoke !== 'function') return { ok: false, error: ASK_AI_UNREACHABLE };
  const body = { messages: (messages || []).map((m) => ({ role: m.role, content: m.content })) };
  if (opsLocationId) body.ops_location_id = opsLocationId;
  if (pin) body.pin = String(pin);
  if (surface === 'office') body.surface = 'office';
  try {
    const { data, error } = await withTimeout(invoke('ai-assistant', { body }), ms, 'AI assistant');
    if (error || !data || data.error) return { ok: false, error: await errorWords(error, data) };
    const proposals = (Array.isArray(data.proposals) ? data.proposals : []).filter((p) => p && typeof p.name === 'string' && p.input && typeof p.input === 'object');
    return { ok: true, reply: String(data.reply || ''), proposals };
  } catch (e) {
    return { ok: false, error: e instanceof TimeoutError ? ASK_AI_UNREACHABLE : (e?.message || ASK_AI_UNREACHABLE) };
  }
}
