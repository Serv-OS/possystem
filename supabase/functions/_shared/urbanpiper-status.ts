// supabase/functions/_shared/urbanpiper-status.ts
//
// Send one of our order actions to UrbanPiper (urbanpiper-order-status, an auto accept, and the
// reconcile run). The rules are urbanpiper-map.ts upStatusForAction: forward only, Acknowledged
// before Food Ready, a POS cancel only before Acknowledged, never on a platform that takes cancels on
// its own tablet. Each status UrbanPiper takes is recorded on the link at once, so a retry never
// sends it twice. A failure is kept on the link (push_action, push_error, push_attempts) and tried
// again by the reconcile run, PUSH_MAX_ATTEMPTS times at most; a refusal (a 4xx other than 429) is
// never tried again. Either way the last failure is marked push_error_final (the POS and the
// watchdog show it).
//
// The reconcile run also sends what the POS did but UrbanPiper never heard (the POS call was lost):
// a queue row at prep, ready or collected whose link has not had that status sent.

import { upStatusForAction, CANCEL_REASON_CODES, STATUS_RANK } from './urbanpiper-map.ts';
import { connectionFor, upClientFor, nowIso, nowMs, type EnvGet } from './urbanpiper-ingest.ts';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A status push is tried this many times at most (the POS's own call is the first). */
export const PUSH_MAX_ATTEMPTS = 5;
/** The reconcile run leaves a POS action this long to arrive by itself before sending it. */
export const LOST_PUSH_GRACE_MS = 60_000;

/** Is this error worth trying again? Network, 5xx and 429 are; any other 4xx is a refusal. */
export function retryable(e: any): boolean {
  const status = Number(e?.status);
  if (!Number.isFinite(status) || status === 0) return true;
  if (status === 429) return true;
  return !(status >= 400 && status < 500);
}

export async function sendOrderAction(sb: any, env: EnvGet, link: any, action: string, opts: { prepMinutes?: unknown; delayMinutes?: unknown; reason?: unknown; reasonCode?: unknown } = {}) {
  const { data: order } = await sb.from('order_queue').select('ref, status, customer').eq('location_id', link.location_id).eq('ref', link.ref).maybeSingle();
  const conn = await connectionFor(sb, String(link.location_id));
  // prep_minutes when the POS sends it; else the site's default prep time plus the delay pill
  let prepMinutes = Number(opts.prepMinutes);
  if (!(prepMinutes > 0) && action === 'accept') {
    const delay = Math.max(0, Math.round(Number(opts.delayMinutes) || 0));
    prepMinutes = (Number(conn?.default_prep_minutes) || 0) + delay;
  }
  const code = opts.reasonCode ? String(opts.reasonCode) : null;
  const plan: any = upStatusForAction(action, link, order, {
    prepMinutes, reasonCode: code && CANCEL_REASON_CODES.includes(code) ? code : null,
    message: opts.reason ? String(opts.reason) : null,
  });
  const ignored = plan.platformIgnores && plan.platformIgnores.length ? { ignored: plan.platformIgnores } : {};
  if (plan.blocked || (!plan.steps.length && !plan.prepTimeChange)) {
    // nothing to send: a retry waiting for this action has nothing left to do either
    if (link.push_action === action) await sb.from('urbanpiper_order_links').update({ push_action: null, push_error: null, push_attempts: 0, push_error_final: false, updated_at: nowIso() }).eq('ref', link.ref);
    return plan.blocked ? { ok: true, sent: [], blocked: plan.blocked } : { ok: true, sent: [], ...ignored };
  }
  const sent: string[] = [];
  try {
    const client = upClientFor(conn, env);
    for (const step of plan.steps) {
      await client.updateOrderStatus(String(link.up_order_id), step);
      sent.push(step.new_status);
      await sb.from('urbanpiper_order_links').update({ pushed_status: step.new_status, pushed_at: nowIso(), push_error: null, push_action: null, push_attempts: 0, push_error_final: false, updated_at: nowIso() }).eq('ref', link.ref);
    }
    let prepNote: string | null = null;
    if (plan.prepTimeChange) {
      try { await client.updatePrepTime(String(link.up_order_id), plan.prepTimeChange); }
      catch (e) { prepNote = `The new prep time did not reach ${link.channel_name || 'the delivery app'}.`; console.warn('[urbanpiper] prep time:', errText(e)); }
    }
    return { ok: true, sent, ...ignored, ...(prepNote ? { note: prepNote } : {}) };
  } catch (e) {
    const msg = errText(e).slice(0, 300);
    const attempts = (link.push_action === action ? Number(link.push_attempts) || 0 : 0) + 1;
    const final = attempts >= PUSH_MAX_ATTEMPTS || !retryable(e);
    await sb.from('urbanpiper_order_links').update({ push_error: msg, push_action: action, push_attempts: attempts, push_error_final: final, updated_at: nowIso() }).eq('ref', link.ref);
    const name = link.channel_name || 'The delivery app';
    return {
      ok: false, sent,
      error: final
        ? `${name} did not take the change, and ServOS will not send it again. Check the order on the ${name} tablet. (${msg})`
        : `UrbanPiper did not take the change. ServOS will send it again. (${msg})`,
      final, ...ignored,
    };
  }
}

/** The reconcile run: send again every push that failed at this site and may still go (25 a run). */
export async function retryFailedPushes(sb: any, env: EnvGet, loc: string, limit = 25) {
  const { data } = await sb.from('urbanpiper_order_links').select('*').eq('location_id', loc).not('push_error', 'is', null).limit(limit * 2);
  let ok = 0, failed = 0;
  for (const link of (data || []).filter((l: any) => l.push_action && l.push_error_final !== true).slice(0, limit)) {
    const r = await sendOrderAction(sb, env, link, link.push_action);
    if (r.ok) ok++; else failed++;
  }
  return { ok, failed };
}

const QUEUE_ACTION: Record<string, string> = { prep: 'accept', ready: 'ready', collected: 'collected' };
const rank = (s: unknown) => (String(s ?? '') in STATUS_RANK ? STATUS_RANK[String(s)] : 0);

/**
 * The reconcile run: what the POS did but UrbanPiper never heard. For the site's open orders of the
 * last day, a queue row at prep, ready or collected whose link has not had that status sent (and is
 * not waiting on a retry or given up) is sent now. Forward only, so a status already sent is never
 * sent again.
 */
export async function resendLostPushes(sb: any, env: EnvGet, loc: string, limit = 25) {
  const since = new Date(nowMs() - 24 * 60 * 60_000).toISOString();
  const { data: links } = await sb.from('urbanpiper_order_links').select('*').eq('location_id', loc).gte('created_at', since).limit(200);
  const open = (links || []).filter((l: any) => !['Cancelled', 'Completed'].includes(String(l.up_state)) && String(l.pushed_status) !== 'Completed'
    && !l.push_action && l.push_error_final !== true
    && nowMs() - (Date.parse(l.pushed_at || l.created_at || '') || 0) > LOST_PUSH_GRACE_MS);
  let sent = 0;
  for (const link of open.slice(0, limit)) {
    const { data: row } = await sb.from('order_queue').select('ref, status, customer').eq('location_id', loc).eq('ref', link.ref).maybeSingle();
    const action = row ? QUEUE_ACTION[String(row.status)] : null;
    if (!action) continue;
    const plan: any = upStatusForAction(action, link, row);
    if (plan.blocked || !plan.steps.length) continue;
    if (plan.steps.every((s: any) => rank(s.new_status) <= rank(link.pushed_status))) continue;
    const r = await sendOrderAction(sb, env, link, action);
    if (r.ok && r.sent?.length) sent++;
  }
  return { sent };
}
