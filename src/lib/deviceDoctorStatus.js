// src/lib/deviceDoctorStatus.js
//
// 5.12.227: the Device doctor in the POS Status drawer (Peter: "the device doctor should be part of
// the POS under status so it can self heal and you can see that"). This file only talks to the
// edge functions; the drawer draws what comes back (components/StatusDrawerDeviceDoctor.jsx).
//   status   ai-device-doctor { action: 'status' }: the POS itself, no PIN (read only, its own venue)
//   checkNow ai-device-doctor { action: 'run' }: once a minute per venue (the server says how long)
//   decide   ai-actions decide with a manager PIN (lib/aiActions.js decideAiAction)
// No supabase import: the caller hands in `invoke`, so node --test can drive it.

import { withTimeout, TimeoutError } from './withTimeout.js';

export const DOCTOR_STATUS_TIMEOUT_MS = 15000;
export const DOCTOR_UNREACHABLE = 'Could not reach ServOS. Try again.';
// A check runs the doctor for this venue (UniFi can take a while): a minute, then it says so.
export const DOCTOR_CHECK_TIMEOUT_MS = 60000;

async function errorOf(error, data, fallback) {
  if (data?.error) return { words: String(data.error), wait: Number(data.wait) || 0 };
  try {
    const body = await error?.context?.json?.();
    if (body?.error) return { words: String(body.error), wait: Number(body.wait) || 0 };
  } catch { /* not JSON */ }
  return { words: error?.message || fallback, wait: 0 };
}

/** The Device doctor's view for this venue. */
export async function loadDoctorStatus(invoke, { opsLocationId }, ms = DOCTOR_STATUS_TIMEOUT_MS) {
  if (typeof invoke !== 'function' || !opsLocationId) return { ok: false, error: DOCTOR_UNREACHABLE };
  try {
    const { data, error } = await withTimeout(invoke('ai-device-doctor', { body: { action: 'status', ops_location_id: opsLocationId } }), ms, 'Device doctor');
    if (error || !data || data.error) return { ok: false, error: (await errorOf(error, data, 'The Device doctor could not be read.')).words };
    if (data.needs_update) return { ok: true, needsUpdate: true, view: null };
    return { ok: true, needsUpdate: false, view: data };
  } catch (e) {
    return { ok: false, error: e instanceof TimeoutError ? DOCTOR_UNREACHABLE : (e?.message || DOCTOR_UNREACHABLE) };
  }
}

/** Run the doctor for this venue now. { ok, healed } or { ok: false, error, wait } (seconds to wait). */
export async function runDoctorCheck(invoke, { opsLocationId }, ms = DOCTOR_CHECK_TIMEOUT_MS) {
  if (typeof invoke !== 'function' || !opsLocationId) return { ok: false, error: DOCTOR_UNREACHABLE, wait: 0 };
  try {
    const { data, error } = await withTimeout(invoke('ai-device-doctor', { body: { action: 'run', ops_location_id: opsLocationId } }), ms, 'Device check');
    if (error || !data || data.error) { const e = await errorOf(error, data, 'The device check could not run.'); return { ok: false, error: e.words, wait: e.wait }; }
    return { ok: true, healed: Number(data.healed) || 0, proposed: Number(data.proposed) || 0, unifi: data.unifi || null };
  } catch (e) {
    return { ok: false, error: e instanceof TimeoutError ? 'The check is taking a while. Look again in a minute.' : (e?.message || DOCTOR_UNREACHABLE), wait: 0 };
  }
}

/** What a waiting item's buttons say: a reprint and a fixed address are both a manager's Yes. */
export function waitingButtons(kind) {
  if (kind === 'print.retry') return { yes: 'Reprint', no: 'No' };
  if (kind === 'unifi.fixed_ip') return { yes: 'Keep it fixed', no: 'No' };
  if (kind === 'printer.update_ip') return { yes: 'Use new address', no: 'No' };
  return { yes: 'Yes', no: 'No' };
}

/** The PIN prompt's words for an item. */
export function pinWords(item, decision) {
  const what = String(item?.title || 'this').replace(/\.$/, '');
  return decision === 'yes' ? `${what}. A manager PIN says Yes.` : `${what}. A manager PIN says No: nothing is done.`;
}

/** The one line at the top of the section: all well, or how many things need a look. */
export function headline(view) {
  if (!view) return { tone: 'none', text: 'Not checked yet.' };
  if (view.level === 'off') return { tone: 'none', text: 'The Device doctor is switched off.' };
  const down = (view.printers || []).filter((p) => p.state === 'down').length;
  const issues = down + (view.network_down || []).length + (view.old_app || []).length + (view.unifi?.tone === 'bad' ? 1 : 0);
  const waiting = (view.waiting || []).length;
  if (issues) return { tone: 'bad', text: `${issues} thing${issues === 1 ? '' : 's'} need${issues === 1 ? 's' : ''} a look` };
  if (waiting) return { tone: 'warn', text: `${waiting} waiting for a manager` };
  return { tone: 'ok', text: 'All OK' };
}
