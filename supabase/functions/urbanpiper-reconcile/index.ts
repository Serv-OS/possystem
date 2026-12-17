// supabase/functions/urbanpiper-reconcile/index.ts
//
// The safety net, every 2 minutes (pg_cron urbanpiper-reconcile-2min, migration 20270205b, through
// public.call_edge_fn and its vault held key). Each step on its own: a failure never stops the next
// step or the next site.
//   1. every webhook event not processed yet (the webhook's own background work failed or was cut)
//   2. per connected site:
//      a. missed orders: when this run finds the last one was more than 10 minutes ago (we were
//         down), ask UrbanPiper to send again the order relays we did not take (Webhook Order Retry,
//         24 hours at most, 2 calls an hour per business)
//      b. webhooks that did not fit UrbanPiper's 5 a minute
//      c. the menu push: move on a step whose callback came, or give up after 10 minutes with a
//         plain sentence
//      d. order statuses that did not reach UrbanPiper, sent again (5 tries at most, never a refusal),
//         and what the POS did that UrbanPiper never heard (the POS call was lost)
//      e. sold out items: a failed instant push is a full resync; otherwise only the difference
//      f. the menu follows ServOS by itself (the HubRise rules: only once Push menu was pressed, not
//         switched off, a still menu for 90 seconds, nothing sent when nothing changed)
// Auth: Bearer service role, or x-run-secret = URBANPIPER_RECONCILE_SECRET.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import {
  processWaitingEvents, maybeReplay, registerWebhooks, checkMenuPush, syncStock, autoMenu,
} from '../_shared/urbanpiper-sync.ts';
import { retryFailedPushes, resendLostPushes } from '../_shared/urbanpiper-status.ts';
import { connectionFor, patchConnection, nowIso, nowMs } from '../_shared/urbanpiper-ingest.ts';
import { cors, json, env } from '../_shared/urbanpiper-http.ts';

const SUPABASE_URL = env('SUPABASE_URL') ?? '';
const SERVICE_ROLE = env('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const RUN_SECRET = env('URBANPIPER_RECONCILE_SECRET') ?? '';
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: any = {}; try { body = await req.json(); } catch { /* empty body is fine */ }
  const bearer = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  const secret = String(req.headers.get('x-run-secret') ?? body?.secret ?? '').trim();
  if (!((SERVICE_ROLE && bearer === SERVICE_ROLE) || (RUN_SECRET && secret === RUN_SECRET))) {
    return json({ error: 'unauthorised' }, 403);
  }

  const out: any = { ok: true };
  try { out.events = await processWaitingEvents(sb, env); } catch (e) { out.events = `failed: ${msg(e)}`; }

  const { data: conns } = await sb.from('urbanpiper_connections').select('*').eq('status', 'connected').limit(500);
  const budget = { pushes: 0 };
  const results: any[] = [];
  for (const first of (conns || [])) {
    const loc = String(first.location_id);
    const r: any = { location_id: loc };
    const prevRun = first.last_reconcile_at || null;
    try { await patchConnection(sb, loc, { last_reconcile_at: nowIso() }); } catch { /* the steps still run */ }
    const fresh = async () => (await connectionFor(sb, loc)) || first;
    try { r.replay = await maybeReplay(sb, await fresh(), env, prevRun); } catch (e) { r.replay = `failed: ${msg(e)}`; }
    try {
      const c = await fresh();
      const w = c.webhooks || {};
      const due = Array.isArray(w.missing) && w.missing.length && (!w.next_at || Date.parse(w.next_at) <= nowMs());
      r.webhooks = due ? ((await registerWebhooks(sb, c, env)).ok ? 'registered' : 'some still missing') : 'ok';
    } catch (e) { r.webhooks = `failed: ${msg(e)}`; }
    try { r.menu_push = await checkMenuPush(sb, await fresh(), env); } catch (e) { r.menu_push = `failed: ${msg(e)}`; }
    try { r.statuses = await retryFailedPushes(sb, env, loc); } catch (e) { r.statuses = `failed: ${msg(e)}`; }
    try { r.lost_statuses = await resendLostPushes(sb, env, loc); } catch (e) { r.lost_statuses = `failed: ${msg(e)}`; }
    try { r.stock = await syncStock(sb, await fresh(), env); } catch (e) { r.stock = `failed: ${msg(e)}`; }
    try { r.menu = await autoMenu(sb, await fresh(), env, budget); } catch (e) { r.menu = `failed: ${msg(e)}`; }
    results.push(r);
  }
  return json({ ...out, locations: results.length, results });
});
