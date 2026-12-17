// supabase/functions/_shared/urbanpiper-status.ts
//
// Send one of our order actions to UrbanPiper (urbanpiper-order-status, and the reconcile run's
// retry of a push that failed). The rules are urbanpiper-map.ts upStatusForAction: forward only,
// Acknowledged before Food Ready, a POS cancel only before Acknowledged, never on a platform that
// takes cancels on its own tablet. Each status UrbanPiper takes is recorded on the link at once, so a
// retry never sends it twice; a failure is kept on the link (push_action, push_error).

import { upStatusForAction } from './urbanpiper-map.ts';
import { connectionFor, upClientFor, nowIso, type EnvGet } from './urbanpiper-ingest.ts';

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export async function sendOrderAction(sb: any, env: EnvGet, link: any, action: string, opts: { prepMinutes?: unknown; delayMinutes?: unknown; reason?: unknown; reasonCode?: unknown } = {}) {
  const { data: order } = await sb.from('order_queue').select('ref, status, customer').eq('location_id', link.location_id).eq('ref', link.ref).maybeSingle();
  const conn = await connectionFor(sb, String(link.location_id));
  // prep_minutes when the POS sends it; else the site's default prep time plus the delay pill
  let prepMinutes = Number(opts.prepMinutes);
  if (!(prepMinutes > 0) && action === 'accept') {
    const delay = Math.max(0, Math.round(Number(opts.delayMinutes) || 0));
    prepMinutes = (Number(conn?.default_prep_minutes) || 0) + delay;
  }
  const plan: any = upStatusForAction(action, link, order, {
    prepMinutes, reasonCode: opts.reasonCode ? String(opts.reasonCode) : null,
    message: opts.reason ? String(opts.reason) : null,
  });
  const ignored = plan.platformIgnores && plan.platformIgnores.length ? { ignored: plan.platformIgnores } : {};
  if (plan.blocked || (!plan.steps.length && !plan.prepTimeChange)) {
    // nothing to send: a retry waiting for this action has nothing left to do either
    if (link.push_action === action) await sb.from('urbanpiper_order_links').update({ push_action: null, push_error: null, updated_at: nowIso() }).eq('ref', link.ref);
    return plan.blocked ? { ok: true, sent: [], blocked: plan.blocked } : { ok: true, sent: [], ...ignored };
  }
  const sent: string[] = [];
  try {
    const client = upClientFor(conn, env);
    for (const step of plan.steps) {
      await client.updateOrderStatus(String(link.up_order_id), step);
      sent.push(step.new_status);
      await sb.from('urbanpiper_order_links').update({ pushed_status: step.new_status, pushed_at: nowIso(), push_error: null, push_action: null, updated_at: nowIso() }).eq('ref', link.ref);
    }
    let prepNote: string | null = null;
    if (plan.prepTimeChange) {
      try { await client.updatePrepTime(String(link.up_order_id), plan.prepTimeChange); }
      catch (e) { prepNote = `The new prep time did not reach ${link.channel_name || 'the delivery app'}.`; console.warn('[urbanpiper] prep time:', errText(e)); }
    }
    return { ok: true, sent, ...ignored, ...(prepNote ? { note: prepNote } : {}) };
  } catch (e) {
    const msg = errText(e).slice(0, 300);
    await sb.from('urbanpiper_order_links').update({ push_error: msg, push_action: action, updated_at: nowIso() }).eq('ref', link.ref);
    return { ok: false, sent, error: `UrbanPiper did not take the change. ServOS will send it again. (${msg})`, ...ignored };
  }
}

/** The reconcile run: send again every push that failed at this site (25 a run at most). */
export async function retryFailedPushes(sb: any, env: EnvGet, loc: string, limit = 25) {
  const { data } = await sb.from('urbanpiper_order_links').select('*').eq('location_id', loc).not('push_error', 'is', null).limit(limit);
  let ok = 0, failed = 0;
  for (const link of (data || [])) {
    if (!link.push_action) continue;
    const r = await sendOrderAction(sb, env, link, link.push_action);
    if (r.ok) ok++; else failed++;
  }
  return { ok, failed };
}
