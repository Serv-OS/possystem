// src/lib/askAi.js
//
// 5.12.224: the phone apps' AI assistant (Owner app and Manager app). The model and its tools run
// on the server (edge function ai-assistant); this sends the conversation and shows the reply.
// The call is raced against a timer: on a phone that has been asleep a call can hang for good
// (the Owner app's 27 Sep 2026 fault), and the screen must say so rather than spin.
// No supabase import here: the caller hands in `invoke`, so node --test can drive it.

import { withTimeout, TimeoutError } from './withTimeout.js';

/** A question can take several reads on the server, so it is given longer than a snapshot. */
export const ASK_AI_TIMEOUT_MS = 45000;
export const ASK_AI_UNREACHABLE = 'Could not reach ServOS. Try again.';

/** The server's own words for a refusal (the AI allowance, a wrong PIN), else the transport's. */
async function errorWords(error, data) {
  if (data?.error) return String(data.error);
  try {
    const body = await error?.context?.json?.();
    if (body?.error) return String(typeof body.error === 'string' ? body.error : body.error?.message || '');
  } catch { /* not JSON */ }
  return error?.message || 'The assistant could not answer just now. Try again.';
}

/**
 * Ask the assistant.
 * @param {(name: string, opts: { body: object }) => Promise<{ data?: any, error?: any }>} invoke
 *        supabase.functions.invoke, bound
 * @param {{ messages: { role: 'user' | 'assistant', content: string }[], opsLocationId?: string | null, pin?: string | null }} a
 * @returns {Promise<{ ok: true, reply: string } | { ok: false, error: string }>}
 */
export async function askAi(invoke, { messages, opsLocationId = null, pin = null }, ms = ASK_AI_TIMEOUT_MS) {
  if (typeof invoke !== 'function') return { ok: false, error: ASK_AI_UNREACHABLE };
  const body = { messages: (messages || []).map((m) => ({ role: m.role, content: m.content })) };
  if (opsLocationId) body.ops_location_id = opsLocationId;
  if (pin) body.pin = String(pin);
  try {
    const { data, error } = await withTimeout(invoke('ai-assistant', { body }), ms, 'AI assistant');
    if (error || !data || data.error) return { ok: false, error: await errorWords(error, data) };
    return { ok: true, reply: String(data.reply || '') };
  } catch (e) {
    return { ok: false, error: e instanceof TimeoutError ? ASK_AI_UNREACHABLE : (e?.message || ASK_AI_UNREACHABLE) };
  }
}
