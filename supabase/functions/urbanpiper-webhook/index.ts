// supabase/functions/urbanpiper-webhook/index.ts
//
// ONE address for every UrbanPiper webhook (order relay, order status, rider, menu, store, store
// action, item and option toggles, menu publish, order retry). PUBLIC: deploy with --no-verify-jwt.
// UrbanPiper webhooks are not signed, so every webhook is registered with our own secret header
// (x-servos-webhook-secret = the secret URBANPIPER_WEBHOOK_SECRET), checked here in constant time.
//
// UrbanPiper gives a webhook 3 seconds to connect and 5 to answer, tries 4 times, then drops it, and
// turns every webhook of the business off for a minute or more after 15 timeouts in a minute. So:
//   1. wrong or missing secret: 401, nothing stored;
//   2. the raw body goes into urbanpiper_events (dedupe_key unique: a repeat is stored once);
//   3. answer 2xx at once. order_placed answers { "order_ref_id": "UP-<id>" } (our order id);
//   4. then process it (EdgeRuntime.waitUntil). Whatever is not processed, the reconcile run
//      (urbanpiper-reconcile, every 2 minutes) processes.
// Never 422 (UrbanPiper never retries a 422). A database we cannot write to answers 503, which
// UrbanPiper retries. A body we cannot read is stored as text and answered 200 (it will not get
// better by being sent again).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { upOrderAck } from '../_shared/urbanpiper-map.ts';
import { recordEvent, processEvent, sameSecret, upEventType, UP_SECRET_HEADER } from '../_shared/urbanpiper-sync.ts';
import { cors, json, env, background } from '../_shared/urbanpiper-http.ts';

const SUPABASE_URL = env('SUPABASE_URL') ?? '';
const SERVICE_ROLE = env('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: true });

  const secret = env('URBANPIPER_WEBHOOK_SECRET') ?? '';
  if (!secret || !sameSecret(req.headers.get(UP_SECRET_HEADER), secret)) {
    return json({ ok: false, error: 'unauthorised' }, 401);
  }

  const raw = await req.text();
  const event = upEventType(req.headers.get('x-upr-event-type'));
  const bizId = (req.headers.get('x-upr-biz-id') || '').trim() || null;
  let body: any;
  try { body = raw ? JSON.parse(raw) : {}; } catch { body = { unreadable: raw.slice(0, 20_000) }; }

  let stored: any;
  try {
    stored = await recordEvent(sb, { event, bizId, raw, body });
  } catch (e) {
    console.warn('[urbanpiper-webhook] could not store:', e instanceof Error ? e.message : e);
    return json({ ok: false, error: 'try again' }, 503);
  }
  if (stored.row && event && !body?.unreadable) background(processEvent(sb, env, stored.row));

  if (event === 'order_placed' && stored.parsed?.upOrderId != null) return json(upOrderAck(stored.parsed.upOrderId));
  return json({ ok: true });
});
