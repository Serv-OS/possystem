// supabase/functions/urbanpiper-stock-push/index.ts
//
// Sold out (86) items to UrbanPiper, so the platforms stop selling them.
// POST { ops_location_id, changes: [{ id, available }] }   the instant push from the POS 86 button
//      { ops_location_id, full: true }                     every item and option on, then the sold
//                                                          out set off (a resync)
// ids are the site's own item ids; on the Multi site menu they go up as the central ids. A sold out
// product takes the options that sell it (Oat milk the item is Oat milk the option). Only what
// UrbanPiper does not hold already is sent. A failure answers 502 and marks the site's stock to be
// resent by the reconcile run.
// Who may call: Back Office staff of the site, the service role, or a paired device of THIS site.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { requireUpAccess, pushStockChanges, resyncStock } from '../_shared/urbanpiper-sync.ts';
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

  const access = await requireUpAccess(sb, req, loc, SERVICE_ROLE, { device: true });
  if (!access.ok) return json({ error: access.error }, access.status);

  try {
    const conn = await connectionFor(sb, loc);
    if (!conn || conn.status !== 'connected') return json({ ok: true, skipped: 'not connected' });
    if (body?.full) return json(await resyncStock(sb, conn, env));
    const changes = Array.isArray(body?.changes) ? body.changes : [];
    if (!changes.length) return json({ ok: true, skipped: 'no changes' });
    return json(await pushStockChanges(sb, conn, env, changes));
  } catch (e) {
    return errorAnswer(e, 502);
  }
});
