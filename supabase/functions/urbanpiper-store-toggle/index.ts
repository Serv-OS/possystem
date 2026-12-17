// supabase/functions/urbanpiper-store-toggle/index.ts
//
// Pause or resume ordering on the delivery apps for this site.
// POST { ops_location_id, action: 'pause' | 'resume', minutes?, platforms? }
//   pause   minutes: back on by itself after that many (5 minutes to 30 days; under 6 becomes 6, the
//           UrbanPiper floor plus a margin). No minutes: paused until resumed.
//   resume  ordering back on.
//   platforms: the codes to act on (default: every platform of the site's store).
// Answer: { ok, paused: { until, platforms, at } | null, request_id }. UrbanPiper confirms each
// platform later by callback (store_action); the status shows it per platform.
// Who may call: Back Office staff of the site, the service role, or a paired device of THIS site (the
// POS Orders screen has a Pause orders control).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { storeTogglePayload } from '../_shared/urbanpiper-map.ts';
import { requireUpAccess, UpUserError } from '../_shared/urbanpiper-sync.ts';
import { connectionFor, patchConnection, storePlatforms, upClientFor, nowIso, nowMs } from '../_shared/urbanpiper-ingest.ts';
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
  const action = String(body?.action || '');
  if (!loc) return json({ error: 'ops_location_id required' }, 400);
  if (action !== 'pause' && action !== 'resume') return json({ error: 'action must be pause or resume' }, 400);

  const access = await requireUpAccess(sb, req, loc, SERVICE_ROLE, { device: true });
  if (!access.ok) return json({ error: access.error }, access.status);

  try {
    const conn = await connectionFor(sb, loc);
    if (!conn || conn.status !== 'connected') throw new UpUserError('Connect this site to UrbanPiper first.');
    const asked = Array.isArray(body?.platforms) ? body.platforms.map((p: any) => String(p).trim().toLowerCase()).filter(Boolean) : [];
    const platforms = asked.length ? asked : storePlatforms(conn);
    if (!platforms.length) throw new UpUserError('Pick the delivery apps for this site first.');
    const minutes = Number(body?.minutes);
    const now = nowMs();
    let payload: any;
    try {
      payload = storeTogglePayload({
        locationRefId: conn.store_ref, platforms, action: action === 'pause' ? 'disable' : 'enable',
        turnOnAt: action === 'pause' && minutes > 0 ? now + minutes * 60_000 : null,
        reasonCode: action === 'pause' ? (body?.reason_code || 'other') : null, reason: body?.reason || null, nowMs: now,
      });
    } catch (e) {
      throw new UpUserError(e instanceof Error ? e.message : String(e));
    }
    const res = await upClientFor(conn, env).storeAction(payload);
    const ref = String(res?.reference_id || res?.reference || '') || null;
    if (ref) await sb.from('urbanpiper_requests').insert({ reference_id: ref, location_id: loc, biz_id: conn.biz_id, kind: 'store_toggle', status: 'waiting', payload, sent_at: nowIso() });
    const left = action === 'resume' && conn.paused ? (conn.paused.platforms || []).filter((p: string) => !platforms.includes(p)) : [];
    const paused = action === 'pause'
      ? { until: payload.turn_on_at ? new Date(payload.turn_on_at).toISOString() : null, platforms, at: nowIso() }
      : (left.length ? { ...conn.paused, platforms: left } : null);
    await patchConnection(sb, loc, { paused });
    return json({ ok: true, paused, request_id: ref });
  } catch (e) {
    return errorAnswer(e, 502);
  }
});
