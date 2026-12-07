// src/lib/aiActions.js
//
// 5.12.225: AI action items for the screens (Manager app Home, Owner app, Back Office AI Assistant).
// The AI suggests; a person taps Yes or No; only on Yes does the server carry it out (edge function
// ai-actions, which runs it through manager-approve as that person). This file only talks to it.
// No supabase import here: the caller hands in `invoke`, so node --test can drive it.
//
// The list is raced against a timer (a phone woken from sleep can hang a call for good). A Yes or
// No is NEVER timed: a lost answer must not look like a refusal (the Manager app's rule for writes).

import { withTimeout, TimeoutError } from './withTimeout.js';

export const AI_ACTIONS_LIST_TIMEOUT_MS = 20000;
export const AI_ACTIONS_UNREACHABLE = 'Could not reach ServOS. Try again.';

async function errorWords(error, data, fallback) {
  if (data?.error) return String(data.error);
  try {
    const body = await error?.context?.json?.();
    if (body?.error) return String(typeof body.error === 'string' ? body.error : body.error?.message || '');
  } catch { /* not JSON */ }
  return error?.message || fallback;
}

/**
 * The waiting items, the last two days' answered ones and the latest brief per venue.
 * @returns {Promise<{ ok: true, items: object[], briefs: object[], mayApprove: boolean, needsUpdate: boolean } | { ok: false, error: string }>}
 */
export async function listAiActions(invoke, { opsLocationId = null, pin = null, history = false } = {}, ms = AI_ACTIONS_LIST_TIMEOUT_MS) {
  if (typeof invoke !== 'function') return { ok: false, error: AI_ACTIONS_UNREACHABLE };
  const body = { action: 'list' };
  if (opsLocationId) body.ops_location_id = opsLocationId;
  if (pin) body.pin = String(pin);
  if (history) body.history = true;
  try {
    const { data, error } = await withTimeout(invoke('ai-actions', { body }), ms, 'Action items');
    if (error || !data || data.error) return { ok: false, error: await errorWords(error, data, 'Action items could not be loaded.') };
    return { ok: true, items: Array.isArray(data.items) ? data.items : [], briefs: Array.isArray(data.briefs) ? data.briefs : [], mayApprove: data.may_approve === true, needsUpdate: data.needs_update === true };
  } catch (e) {
    return { ok: false, error: e instanceof TimeoutError ? AI_ACTIONS_UNREACHABLE : (e?.message || AI_ACTIONS_UNREACHABLE) };
  }
}

/**
 * Yes or No to one item. Never timed (see above).
 * @param {{ id: string, decision: 'yes' | 'no', opsLocationId?: string | null, pin?: string | null }} a
 * @returns {Promise<{ ok: true, item: object } | { ok: false, error: string }>}
 */
export async function decideAiAction(invoke, { id, decision, opsLocationId = null, pin = null }) {
  if (typeof invoke !== 'function') return { ok: false, error: AI_ACTIONS_UNREACHABLE };
  if (decision !== 'yes' && decision !== 'no') return { ok: false, error: 'Say Yes or No.' };
  const body = { action: 'decide', id, decision };
  if (opsLocationId) body.ops_location_id = opsLocationId;
  if (pin) body.pin = String(pin);
  try {
    const { data, error } = await invoke('ai-actions', { body });
    if (error || !data || data.error || !data.item) return { ok: false, error: await errorWords(error, data, 'That could not be done just now.') };
    return { ok: true, item: data.item };
  } catch (e) {
    return { ok: false, error: e?.message || AI_ACTIONS_UNREACHABLE };
  }
}

/** The items a screen shows: waiting first (oldest first), then answered (newest first). */
export function splitItems(items) {
  const list = Array.isArray(items) ? items : [];
  const waiting = list.filter((i) => i?.status === 'pending');
  const answered = list.filter((i) => i && i.status !== 'pending')
    .sort((a, b) => String(b.decided_at || b.created_at || '').localeCompare(String(a.decided_at || a.created_at || '')));
  return { waiting, answered };
}

/** Replace one item in the list with its new state (after a Yes or No). */
export function withItem(items, item) {
  if (!item?.id) return items || [];
  const list = Array.isArray(items) ? items : [];
  return list.some((i) => i?.id === item.id) ? list.map((i) => (i?.id === item.id ? item : i)) : [item, ...list];
}

/** "Ready", "Done", ... the status as a person reads it. */
export function statusWords(status) {
  switch (status) {
    case 'pending': return 'Waiting';
    case 'approved': return 'Running';
    case 'done': return 'Done';
    case 'declined': return 'Said no';
    case 'failed': return 'Not done';
    case 'expired': return 'Expired';
    default: return String(status || '');
  }
}
