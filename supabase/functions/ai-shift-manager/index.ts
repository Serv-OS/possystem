// supabase/functions/ai-shift-manager/index.ts (5.12.235, AI Manager release 3: the Shift manager)
//
//   POST { action: 'cron' }   pg_cron job 'ai-shift-manager' every 5 minutes, header x-cron-key (vault
//                             secret ai_shift_cron_key, checked by public.ai_shift_cron_ok), or the
//                             service role. Nobody else.
//     200 { ok, venues, proposed }
//
// Reads the rota (wf_shifts, published), the clock ins (wf_timesheets) and time off (wf_time_off) of
// every venue with a shift or an open timesheet around now, and writes action items (ai_actions,
// agent shift_manager) by the rules in _shared/shiftManager.js: no shows, still clocked in after the
// shift, breaks due (UK). It never writes to a workforce table: a clock out happens only when a
// manager says Yes (ai-actions, through manager-approve). No AI call, no cost.
// Demo venues, companies with AI off (ai_settings.enabled = false) and companies that turned the
// Shift manager off (ai_agent_settings shift_manager = off) are left out.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { CRON_KEY_HEADER, isServiceRoleBearer } from '../_shared/cronKey.js';
import { aiCallerTools } from '../_shared/aiCaller.ts';
import { SHIFT_AGENT, shiftFindings, shiftLevelOf } from '../_shared/shiftManager.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const ops = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
const platform = createClient(Deno.env.get('PLATFORM_SUPABASE_URL') ?? '', Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });
const { readVenues } = aiCallerTools({ ops, platform, serviceRole: SERVICE_ROLE });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DAY = 86400000;
const day = (t: number) => new Date(t).toISOString().slice(0, 10);
const groupBy = (rows: any[]) => { const m: Record<string, any[]> = {}; for (const r of rows ?? []) (m[String(r.location_id)] ||= []).push(r); return m; };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
  if (body?.action !== 'cron') return json({ error: 'unknown action' }, 400);

  if (!isServiceRoleBearer(req.headers.get('Authorization'), SERVICE_ROLE)) {
    const key = String(req.headers.get(CRON_KEY_HEADER) ?? '').trim();
    if (!key) return json({ error: 'not authorised' }, 401);
    const { data: okKey, error } = await ops.rpc('ai_shift_cron_ok', { p_key: key });
    if (error || okKey !== true) return json({ error: 'not authorised' }, 403);
  }

  try {
    const nowMs = Date.now();
    // Venues with a published shift from yesterday to tomorrow (UTC dates cover every venue clock),
    // or anyone clocked in in the last 3 days.
    const [{ data: sh, error: shErr }, { data: open, error: openErr }] = await Promise.all([
      ops.from('wf_shifts').select('id, location_id, staff_id, shift_date, start_time, finish_time, status')
        .eq('status', 'published').gte('shift_date', day(nowMs - DAY)).lte('shift_date', day(nowMs + DAY)).limit(5000),
      ops.from('wf_timesheets').select('id, location_id, staff_id, shift_id, clock_in, clock_out, break_taken, breaks, break_open_at')
        .is('clock_out', null).gte('clock_in', new Date(nowMs - 3 * DAY).toISOString()).limit(5000),
    ]);
    if (shErr || openErr) throw new Error((shErr || openErr)!.message);
    const candidates = [...new Set([...(sh ?? []), ...(open ?? [])].map((r: any) => String(r.location_id)).filter((x) => UUID.test(x)))];
    if (!candidates.length) return json({ ok: true, venues: 0, proposed: 0 });

    const [{ data: locs }, { data: offOrgs }, { data: agentRows }] = await Promise.all([
      ops.from('locations').select('id, org_id, is_demo').in('id', candidates),
      ops.from('ai_settings').select('org_id').eq('enabled', false),
      ops.from('ai_agent_settings').select('org_id, autonomy').eq('agent', SHIFT_AGENT),
    ]);
    const off = new Set((offOrgs ?? []).map((r: any) => String(r.org_id)));
    for (const r of agentRows ?? []) if (shiftLevelOf((r as any).autonomy) === 'off') off.add(String((r as any).org_id));
    const orgOf: Record<string, string> = {};
    const ids = (locs ?? []).filter((l: any) => l.is_demo !== true && l.org_id && !off.has(String(l.org_id))).map((l: any) => { orgOf[l.id] = l.org_id; return String(l.id); });
    if (!ids.length) return json({ ok: true, venues: 0, proposed: 0 });

    const staffIds = [...new Set([...(sh ?? []), ...(open ?? [])].map((r: any) => r.staff_id).filter(Boolean))];
    const [{ data: recentTs }, { data: venueStaff }, { data: namedStaff }, { data: timeOff }, { data: recent }, venues] = await Promise.all([
      ops.from('wf_timesheets').select('id, location_id, staff_id, shift_id, clock_in, clock_out, break_taken, breaks, break_open_at')
        .in('location_id', ids).gte('clock_in', new Date(nowMs - 30 * 3600000).toISOString()).limit(5000),
      ops.from('wf_staff').select('id, location_id, name, status').in('location_id', ids).eq('status', 'active').limit(5000),
      staffIds.length ? ops.from('wf_staff').select('id, location_id, name, status').in('id', staffIds.slice(0, 1000)) : Promise.resolve({ data: [] }),
      ops.from('wf_time_off').select('location_id, staff_id, start_date, end_date, status').in('location_id', ids).eq('status', 'approved')
        .lte('start_date', day(nowMs + DAY)).gte('end_date', day(nowMs - DAY)).limit(5000),
      ops.from('ai_actions').select('location_id, target_key').in('location_id', ids).eq('agent', SHIFT_AGENT).gte('created_at', new Date(nowMs - DAY).toISOString()).limit(5000),
      readVenues(ids),
    ]);

    const shifts = groupBy(sh ?? []), stsheets = groupBy([...(recentTs ?? []), ...(open ?? []).filter((o: any) => !(recentTs ?? []).some((r: any) => r.id === o.id))]);
    const offBy = groupBy(timeOff ?? []);
    const asked = new Set((recent ?? []).map((r: any) => `${r.location_id}|${r.target_key}`));
    const allStaff = [...(venueStaff ?? []), ...(namedStaff ?? [])];
    let proposed = 0;
    for (const id of ids) {
      const v = (venues as any)[id];
      const tz = v?.clock?.timeZone || 'Europe/London';
      const cur = String(v?.currency || '').toUpperCase();
      const findings = shiftFindings({
        shifts: shifts[id] || [], timesheets: (stsheets[id] || []), timeOff: offBy[id] || [],
        staff: allStaff.filter((s: any) => s.location_id === id || (shifts[id] || []).some((x: any) => x.staff_id === s.id) || (stsheets[id] || []).some((x: any) => x.staff_id === s.id)),
        nowMs, timeZone: tz, uk: cur === 'GBP', us: cur === 'USD',
      });
      for (const f of findings) {
        if (asked.has(`${id}|${f.target_key}`)) continue;
        const { error } = await ops.from('ai_actions').insert({
          org_id: orgOf[id], location_id: id, agent: SHIFT_AGENT, kind: f.kind, target_key: f.target_key,
          title: f.title, why: f.why, payload: f.payload, status: 'pending', expires_at: f.expires_at,
        });
        if (!error) proposed += 1;
        else if (String((error as any).code) !== '23505') console.error('[ai-shift-manager] item', id, f.kind, error.message);
      }
    }
    return json({ ok: true, venues: ids.length, proposed });
  } catch (e) {
    console.error('[ai-shift-manager]', (e as Error)?.message);
    return json({ ok: false, error: 'The Shift manager could not run just now.' }, 500);
  }
});
