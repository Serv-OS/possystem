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
import { pinWords } from './manager/pinWords.js';

export const AI_ACTIONS_LIST_TIMEOUT_MS = 20000;
export const AI_ACTIONS_UNREACHABLE = 'Could not reach ServOS. Try again.';

async function errorWords(error, data, fallback) {
  if (data?.error) return pinWords(String(data.error));
  try {
    const body = await error?.context?.json?.();
    if (body?.error) return pinWords(String(typeof body.error === 'string' ? body.error : body.error?.message || ''));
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
    return { ok: true, items: Array.isArray(data.items) ? data.items : [], briefs: Array.isArray(data.briefs) ? data.briefs : [], devices: Array.isArray(data.devices) ? data.devices : [], mayApprove: data.may_approve === true, needsUpdate: data.needs_update === true };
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

// ── 5.12.226: the Device doctor on the screens ─────────────────────────────────────────────────

/** The icon for an item's topic (the server sends topic: printer, network, device). Icons, never emoji. */
export const TOPIC_ICONS = Object.freeze({ printer: 'print', network: 'signal', device: 'tablet' });
export const topicIcon = (topic) => TOPIC_ICONS[topic] || null;

/**
 * One short line for the Manager app Home from the doctor's last look at the venue
 * (device_doctor_state.summary): "Printers: 2 OK" or "Printers: 1 not answering, 3 stuck tickets".
 * null when the doctor has not looked yet. tone: 'ok' | 'warn'.
 */
export function devicesLine(d) {
  const s = d?.summary;
  if (!s || typeof s !== 'object') return null;
  const n = (k) => Math.max(0, Number(s[k]) || 0);
  const parts = [];
  if (n('printers_down')) parts.push(`${n('printers_down')} printer${n('printers_down') === 1 ? '' : 's'} not answering`);
  if (n('stuck_tickets')) parts.push(`${n('stuck_tickets')} stuck ticket${n('stuck_tickets') === 1 ? '' : 's'}`);
  if (n('network_down')) parts.push(`${n('network_down')} network device${n('network_down') === 1 ? '' : 's'} offline`);
  if (n('weak_wifi')) parts.push(`${n('weak_wifi')} on weak WiFi`);
  if (n('old_app')) parts.push(`${n('old_app')} on an old version`);
  if (parts.length) return { tone: 'warn', text: parts.join(', ') };
  if (!n('printers')) return { tone: 'ok', text: 'No printers set up' };
  return { tone: 'ok', text: `${n('printers_ok') || n('printers')} printer${(n('printers_ok') || n('printers')) === 1 ? '' : 's'} OK` };
}

// ── 5.12.227: the Device doctor's level (Back Office, AI Assistant, Action items) ──────────────

/** The levels an owner or admin may choose, in the order the switch shows them. */
export const DOCTOR_LEVELS = Object.freeze([
  { level: 'heal', label: 'Fix by itself', words: 'Fixes a printer that moved address by itself, when it is sure. Reprints and keeping the address fixed still wait for a Yes.' },
  { level: 'suggest', label: 'Suggest only', words: 'Nothing changes until a manager says Yes.' },
  { level: 'off', label: 'Off', words: 'The Device doctor does not check your venues.' },
]);

/** The company's level for the Device doctor, and whether this login may change it. */
export async function getAgentSettings(invoke) {
  if (typeof invoke !== 'function') return { ok: false, error: AI_ACTIONS_UNREACHABLE };
  try {
    const { data, error } = await withTimeout(invoke('ai-actions', { body: { action: 'agent_settings' } }), AI_ACTIONS_LIST_TIMEOUT_MS, 'Agent settings');
    if (error || !data || data.error) return { ok: false, error: await errorWords(error, data, 'The setting could not be read.') };
    return { ok: true, level: data.device_doctor?.level || null, mayChange: data.may_change === true, needsUpdate: data.needs_update === true };
  } catch (e) {
    return { ok: false, error: e instanceof TimeoutError ? AI_ACTIONS_UNREACHABLE : (e?.message || AI_ACTIONS_UNREACHABLE) };
  }
}

/** 5.12.233: every agent's level for the AI Manager: { doctor, brief, mayChange }. */
export async function getAgents(invoke) {
  if (typeof invoke !== 'function') return { ok: false, error: AI_ACTIONS_UNREACHABLE };
  try {
    const { data, error } = await withTimeout(invoke('ai-actions', { body: { action: 'agent_settings' } }), AI_ACTIONS_LIST_TIMEOUT_MS, 'Agent settings');
    if (error || !data || data.error) return { ok: false, error: await errorWords(error, data, 'The AI agents could not be read.') };
    return { ok: true, doctor: data.device_doctor?.level || null, brief: data.morning_brief?.level || (data.device_doctor ? 'suggest' : null), shift: data.shift_manager?.level || (data.device_doctor ? 'suggest' : null), stock: data.stock_watch?.level || (data.device_doctor ? 'suggest' : null), customers: data.customer_care?.level || (data.device_doctor ? 'suggest' : null), money: data.cards_cash?.level || (data.device_doctor ? 'suggest' : null), mayChange: data.may_change === true, needsUpdate: data.needs_update === true };
  } catch (e) {
    return { ok: false, error: e instanceof TimeoutError ? AI_ACTIONS_UNREACHABLE : (e?.message || AI_ACTIONS_UNREACHABLE) };
  }
}

/** 5.12.233: turn the morning brief on ('suggest') or off. Owners and admins; the server checks. */
export async function setBriefLevel(invoke, level, agent = 'morning_brief') {
  if (typeof invoke !== 'function') return { ok: false, error: AI_ACTIONS_UNREACHABLE };
  if (level !== 'suggest' && level !== 'off') return { ok: false, error: 'Choose On or Off.' };
  try {
    const { data, error } = await invoke('ai-actions', { body: { action: 'set_agent', agent, autonomy: level } });
    if (error || !data || data.error) return { ok: false, error: await errorWords(error, data, 'The setting could not be saved.') };
    return { ok: true, level: data[agent]?.level || level };
  } catch (e) {
    return { ok: false, error: e?.message || AI_ACTIONS_UNREACHABLE };
  }
}

/**
 * 5.12.233: "Done by AI" for the AI Manager: every answered item from the last `hours`, newest
 * first, in plain words: what happened and who said so (the AI by itself, or a person's Yes).
 */
export function doneTimeline(items, nowMs = Date.now(), hours = 24) {
  const since = nowMs - hours * 3600000;
  return (Array.isArray(items) ? items : [])
    .filter((i) => i && i.status !== 'pending')
    .map((i) => ({ i, at: Date.parse(i.finished_at || i.decided_at || i.created_at || '') }))
    .filter((x) => Number.isFinite(x.at) && x.at >= since)
    .sort((a, b) => b.at - a.at)
    .map(({ i, at }) => ({
      id: i.id, at, title: i.title, venue: i.venue || '', status: i.status,
      tone: i.status === 'done' ? 'done' : i.status === 'failed' ? 'failed' : 'quiet',
      who: i.decided_by_kind === 'automatic' ? 'By itself' : i.status === 'expired' ? 'Nobody answered' : i.decided_by_name ? `${i.status === 'declined' ? 'No' : 'Yes'} from ${i.decided_by_name}` : '',
      words: i.result_words || statusWords(i.status),
    }));
}

/** Set the Device doctor's level (owners and admins; the server checks). */
export async function setDoctorLevel(invoke, level) {
  if (typeof invoke !== 'function') return { ok: false, error: AI_ACTIONS_UNREACHABLE };
  if (!DOCTOR_LEVELS.some((l) => l.level === level)) return { ok: false, error: 'Choose Fix by itself, Suggest only or Off.' };
  try {
    const { data, error } = await invoke('ai-actions', { body: { action: 'set_agent', agent: 'device_doctor', autonomy: level } });
    if (error || !data || data.error) return { ok: false, error: await errorWords(error, data, 'The setting could not be saved.') };
    return { ok: true, level: data.device_doctor?.level || level };
  } catch (e) {
    return { ok: false, error: e?.message || AI_ACTIONS_UNREACHABLE };
  }
}
