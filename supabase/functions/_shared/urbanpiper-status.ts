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

import { upStatusForAction, CANCEL_REASON_CODES, STATUS_RANK, clampPrepMinutes } from './urbanpiper-map.ts';
import { connectionFor, upClientFor, nowIso, nowMs, type EnvGet } from './urbanpiper-ingest.ts';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A status push is tried this many times IN ALL for failures that are not UrbanPiper's passing
 *  trouble (docs: "A maximum of 3 retry attempts to our system are allowed"). The client makes one try
 *  per call; network, 429 and 5xx failures are spaced and not counted (failureKind). */
export const PUSH_MAX_ATTEMPTS = 3;
/** The reconcile run leaves a POS action this long to arrive by itself before sending it. */
export const LOST_PUSH_GRACE_MS = 60_000;

/** A failure that is UrbanPiper's (or the network's) passing trouble, not ours: it is tried again,
 *  spaced, and does NOT count toward PUSH_MAX_ATTEMPTS, so an order gets through an outage. */
export const PUSH_RETRY_SPACING_MS = 2 * 60_000;
/** A passing failure is given up only once the order is this old (it no longer matters by then). */
export const PUSH_GIVE_UP_AFTER_MS = 24 * 60 * 60_000;

/** 'permanent' (a refusal: a 4xx other than 429, never tried again), 'transient' (network, timeout,
 *  429, 5xx: tried again, not counted) or 'other' (anything else: counted toward PUSH_MAX_ATTEMPTS). */
export function failureKind(e: any): 'permanent' | 'transient' | 'other' {
  const status = Number(e?.status);
  if (!Number.isFinite(status)) return 'other';
  if (status === 0 || status === 429 || status >= 500) return 'transient';
  if (status >= 400 && status < 500) return 'permanent';
  return 'other';
}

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
  // (one range, UP_PREP_MINUTES: 1 to 180, default 15)
  let prepMinutes = Number(opts.prepMinutes) > 0 ? clampPrepMinutes(opts.prepMinutes) : 0;
  if (!prepMinutes && action === 'accept') {
    const delay = Math.max(0, Math.round(Number(opts.delayMinutes) || 0));
    prepMinutes = clampPrepMinutes(clampPrepMinutes(conn?.default_prep_minutes) + delay);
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
    if (plan.blocked) return { ok: true, sent: [], blocked: plan.blocked };
    // already finished at UrbanPiper: not a refusal, the POS goes on (a void, a collected)
    if (plan.already) return { ok: true, sent: [], already: plan.already, note: plan.note };
    return { ok: true, sent: [], ...ignored };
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
    const kind = failureKind(e);
    const prev = link.push_action === action ? Number(link.push_attempts) || 0 : 0;
    const attempts = kind === 'other' ? prev + 1 : prev;
    const old = nowMs() - (Date.parse(link.created_at || '') || nowMs()) > PUSH_GIVE_UP_AFTER_MS;
    const final = kind === 'permanent' || attempts >= PUSH_MAX_ATTEMPTS || (kind === 'transient' && old);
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

/** The reconcile run: send again every push that failed at this site and may still go (25 a run).
 *  Given up pushes are left out in the query, so they can never fill the read (review 3, 4). */
export async function retryFailedPushes(sb: any, env: EnvGet, loc: string, limit = 25) {
  // spaced: a link is tried again only when its last try is PUSH_RETRY_SPACING_MS old
  const before = new Date(nowMs() - PUSH_RETRY_SPACING_MS).toISOString();
  const { data } = await sb.from('urbanpiper_order_links').select('*').eq('location_id', loc)
    .not('push_error', 'is', null).eq('push_error_final', false).lte('updated_at', before).order('updated_at').limit(limit);
  let ok = 0, failed = 0;
  for (const link of (data || []).filter((l: any) => l.push_action)) {
    const r = await sendOrderAction(sb, env, link, link.push_action);
    if (r.ok) ok++; else failed++;
  }
  return { ok, failed };
}

const rank = (s: unknown) => (String(s ?? '') in STATUS_RANK ? STATUS_RANK[String(s)] : 0);

/** The action a queue status stands for. Collected by our own rider is Delivered (Dispatched, then
 *  Completed); by the platform's rider or the customer it is Collected (Completed). */
export function actionForQueue(status: unknown, deliveryType: unknown): string | null {
  switch (String(status ?? '')) {
    case 'prep': return 'accept';
    case 'ready': return 'ready';
    case 'collected': return String(deliveryType ?? '') === 'self' ? 'delivered' : 'collected';
    default: return null;
  }
}

/**
 * The reconcile run: what the POS did but UrbanPiper never heard (the POS call was lost), a POS
 * cancel or reject included (with the reason the POS saved in customer.cancelReasonCode, else
 * unspecified). The site's
 * open links of the last day (closed ones filtered in the query, newest first), their queue rows in
 * one read. A row the POS changed less than LOST_PUSH_GRACE_MS ago is left to the POS's own call
 * (order_queue.updated_at, set on every update). Only links that actually send count toward `limit`.
 * Forward only: a status already sent is never sent again.
 */
export async function resendLostPushes(sb: any, env: EnvGet, loc: string, limit = 25) {
  const since = new Date(nowMs() - 24 * 60 * 60_000).toISOString();
  const { data: links } = await sb.from('urbanpiper_order_links').select('*').eq('location_id', loc)
    .gte('created_at', since).not('up_state', 'in', '(Cancelled,Completed)').is('push_action', null).eq('push_error_final', false)
    .order('created_at', { ascending: false }).limit(200);
  const open = (links || []).filter((l: any) => String(l.pushed_status) !== 'Completed'
    && nowMs() - (Date.parse(l.pushed_at || l.created_at || '') || 0) > LOST_PUSH_GRACE_MS);
  if (!open.length) return { sent: 0 };
  const { data: rows } = await sb.from('order_queue').select('ref, status, customer, updated_at').eq('location_id', loc).in('ref', open.map((l: any) => l.ref));
  const byRef = new Map((rows || []).map((r: any) => [String(r.ref), r]));
  let sent = 0;
  for (const link of open) {
    if (sent >= limit) break;
    const row: any = byRef.get(String(link.ref));
    let action: string | null;
    let reasonCode: string | null = null;
    if (!row) {
      // The POS removes an order it rejects (it is never accepted first). A row gone while the order
      // was never accepted by anyone, and never cancelled by the platform (the link would say
      // Cancelled), is a reject whose call was lost.
      if (link.pushed_status || String(link.up_state || 'Placed') !== 'Placed' || link.platform_accepted) continue;
      action = 'reject';
    } else {
      if (nowMs() - (Date.parse(row.updated_at || '') || 0) < LOST_PUSH_GRACE_MS) continue;   // the POS call may still be on its way
      if (row.status === 'cancelled') {
        // a POS cancel (a platform cancel or an edit sets the link to Cancelled, so it is not here)
        if (row.customer?.replacedBy || row.customer?.modified) continue;
        action = 'cancel';
        const saved = String(row.customer?.cancelReasonCode || '');
        reasonCode = CANCEL_REASON_CODES.includes(saved) ? saved : 'unspecified';
      } else {
        action = actionForQueue(row.status, link.delivery_type);
      }
    }
    if (!action) continue;
    // the rules decide: a cancel only before Acknowledged, never on a tablet accepting platform
    const plan: any = upStatusForAction(action, link, row || null, { reasonCode });
    if (plan.blocked || plan.already || !plan.steps.length) continue;
    if (plan.steps.every((st: any) => rank(st.new_status) <= rank(link.pushed_status))) continue;
    const r = await sendOrderAction(sb, env, link, action, reasonCode ? { reasonCode } : {});
    if (r.ok && r.sent?.length) sent++;
  }
  return { sent };
}
