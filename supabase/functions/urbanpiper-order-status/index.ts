// supabase/functions/urbanpiper-order-status/index.ts
//
// A ServOS order action, sent on to UrbanPiper (and through it to the platform).
// POST { ops_location_id, ref, action, prep_minutes?, delay_minutes?, reason?, reason_code? }
//   accept with no prep_minutes: the site's default prep time plus delay_minutes
//   action: accept | prep | ready | collected | delivered | reject | cancel
//   delivered: a self delivery order handed over by our own rider (Dispatched, then Completed)
//   reason_code (reject, cancel): one of UP_CANCEL_REASONS (urbanpiper-map.ts); another is refused
// Answer: { ok, sent: ['Acknowledged', 'Food Ready'], blocked?: sentence, ignored?: [...] }
//   sent     the statuses UrbanPiper took, in order (Food Ready sends Acknowledged first if it was
//            not sent yet; forward only, a status already sent is never sent again)
//   blocked  a plain sentence when the action cannot go to UrbanPiper ("Cancel the order on the
//            Deliveroo tablet."); nothing was sent
//   ignored  statuses the platform itself does not act on (Deliveroo and Just Eat ignore
//            Acknowledged, Completed and Cancelled; they still go to UrbanPiper)
// A failure answers 502 { ok: false, error } and is kept on the link: the reconcile run sends it again.
// Who may call: Back Office staff of the site, the service role, or a paired device of THIS site (an
// anonymous session of another site's device is refused). The order must belong to the site.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { requireUpAccess } from '../_shared/urbanpiper-sync.ts';
import { sendOrderAction } from '../_shared/urbanpiper-status.ts';
import { CANCEL_REASON_CODES } from '../_shared/urbanpiper-map.ts';
import { cors, json, env, bodyLocation } from '../_shared/urbanpiper-http.ts';

const SUPABASE_URL = env('SUPABASE_URL') ?? '';
const SERVICE_ROLE = env('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });

const ACTIONS = new Set(['accept', 'prep', 'ready', 'collected', 'delivered', 'reject', 'cancel']);

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }
  const loc = bodyLocation(body);
  const ref = String(body?.ref || '');
  const action = String(body?.action || '');
  if (!loc || !ref || !action) return json({ error: 'ops_location_id, ref and action required' }, 400);
  if (!ACTIONS.has(action)) return json({ error: `unknown action: ${action}` }, 400);
  const reasonCode = body?.reason_code == null || body.reason_code === '' ? null : String(body.reason_code);
  if (reasonCode && ((action !== 'reject' && action !== 'cancel') || !CANCEL_REASON_CODES.includes(reasonCode))) {
    return json({ error: 'Pick a reason from the list.' }, 400);
  }

  const access = await requireUpAccess(sb, req, loc, SERVICE_ROLE, { device: true });
  if (!access.ok) return json({ error: access.error }, access.status);

  const { data: link } = await sb.from('urbanpiper_order_links').select('*').eq('ref', ref).maybeSingle();
  if (!link) return json({ ok: true, skipped: 'not an UrbanPiper order', sent: [] });
  if (String(link.location_id) !== loc) return json({ error: 'order does not belong to this location' }, 403);

  const out = await sendOrderAction(sb, env, link, action, { prepMinutes: body?.prep_minutes, delayMinutes: body?.delay_minutes, reason: body?.reason, reasonCode });
  return json(out, out.ok ? 200 : 502);
});
