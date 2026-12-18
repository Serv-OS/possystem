// supabase/functions/urbanpiper-menu-push/index.ts
//
// Send the site's menu to UrbanPiper.
// POST { ops_location_id, preview?: true, flush?: true }
//   flush   the master call also flushes (removes from UrbanPiper whatever this send leaves out);
//           Back Office only, behind a confirm on the card; never on the automatic push
//   preview -> { ok, preview: true, warnings, counts }   nothing is sent
//   send    -> { ok, request_ids, warnings, counts }     the result arrives later by callback; the
//              Back Office reads it with urbanpiper-connect status (menu.state 'waiting' then 'done'
//              or 'failed', menu.errors per item)
// Steps: the business's master menu ('-1', categories, items, option groups and options once for
// every site of the business), then this site's store call (prices, availability, sort order), then
// publish to the site's delivery apps. Each step waits for UrbanPiper's callback; 1 menu call per 5
// seconds per business. A push already on its way answers 409 with a sentence.
// Who may call: Back Office staff of the site, or the service role.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { requireUpAccess, startMenuPush } from '../_shared/urbanpiper-sync.ts';
import { connectionFor } from '../_shared/urbanpiper-ingest.ts';
import { cors, json, env, bodyLocation, errorAnswer } from '../_shared/urbanpiper-http.ts';

const SUPABASE_URL = env('SUPABASE_URL') ?? '';
const SERVICE_ROLE = env('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }
  const loc = bodyLocation(body);
  if (!loc) return json({ error: 'ops_location_id required' }, 400);

  const access = await requireUpAccess(sb, req, loc, SERVICE_ROLE);
  if (!access.ok) return json({ error: access.error }, access.status);

  try {
    const conn = await connectionFor(sb, loc);
    if (!conn || conn.status !== 'connected') return json({ ok: false, error: 'Connect this site to UrbanPiper first.' }, 400);
    return json(await startMenuPush(sb, conn, env, { preview: body?.preview === true, flush: body?.flush === true }));
  } catch (e) {
    return errorAnswer(e, 502);
  }
});
