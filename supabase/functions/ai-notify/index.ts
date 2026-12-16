// supabase/functions/ai-notify/index.ts (5.12.234, AI Manager release 2: alerts)
//
//   POST { action: 'cron' }   pg_cron job 'ai-notify' every 5 minutes, header x-cron-key (vault
//                             secret ai_notify_cron_key, checked by public.ai_notify_cron_ok), or the
//                             service role. Nobody else.
//     200 { ok, devices, sent, gone }
//
// Every device in ai_alert_devices (level not off) gets at most ONE summary of the action items
// waiting in its venues, by the rules in _shared/aiNotify.js (new items only, one every 15 minutes,
// opening hours, urgent always). The words are the items' own titles. A note about pay or profit goes
// only to an office login that may see pay (itemsForLevel): a Manager app device is shared, so it never
// hears of one, and neither its words nor its count say it is there.
// Demo venues and companies that switched AI off (ai_settings.enabled = false) are left out.
// A device Apple or the browser says is gone is deleted. No AI call, no cost.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { CRON_KEY_HEADER, isServiceRoleBearer } from '../_shared/cronKey.js';
import { sendPush } from '../_shared/push.ts';
import { aiCallerTools } from '../_shared/aiCaller.ts';
import { planAlert, cleanOpenUrl } from '../_shared/aiNotify.js';
import { venueStatus } from '../_shared/customerAppRules.js';
import { itemsForLevel } from '../_shared/aiActions.js';
import { levelForOfficeRole } from '../_shared/aiAssistantCore.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const ops = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
const platform = createClient(Deno.env.get('PLATFORM_SUPABASE_URL') ?? '', Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });
const { officeVenues, readVenues } = aiCallerTools({ ops, platform, serviceRole: SERVICE_ROLE });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isMissing = (e: any) => !!e && /42P01|42703|PGRST204|PGRST205|does not exist|Could not find the/i.test(`${e.code || ''} ${e.message || ''}`);

// Opening hours live on the Platform venue row (linked by ops_location_id, or the same id).
async function venueOpen(ids: string[], timeZones: Record<string, string>): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!ids.length) return out;
  const list = ids.join(',');
  const { data } = await platform.from('locations').select('id, ops_location_id, opening_hours, timezone').or(`ops_location_id.in.(${list}),id.in.(${list})`).limit(1000);
  const now = new Date();
  for (const id of ids) {
    const row = (data ?? []).find((r: any) => r.ops_location_id === id) || (data ?? []).find((r: any) => r.id === id);
    out[id] = row ? venueStatus(row.opening_hours, timeZones[id] || row.timezone || 'Europe/London', now) : 'unknown';
  }
  return out;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: 'bad json' }, 400); }
  if (body?.action !== 'cron') return json({ error: 'unknown action' }, 400);

  const service = isServiceRoleBearer(req.headers.get('Authorization'), SERVICE_ROLE);
  if (!service) {
    // Fails closed: no key, a wrong key, or no check function (the SQL not run) is refused.
    const key = String(req.headers.get(CRON_KEY_HEADER) ?? '').trim();
    if (!key) return json({ error: 'not authorised' }, 401);
    const { data: okKey, error } = await ops.rpc('ai_notify_cron_ok', { p_key: key });
    if (error || okKey !== true) return json({ error: 'not authorised' }, 403);
  }

  try {
    const { data: devs, error: devErr } = await ops.from('ai_alert_devices')
      .select('id, org_id, app, location_id, user_id, platform, token, subscription, environment, level, open_url, created_at, last_sent_at, last_item_at')
      .neq('level', 'off').limit(2000);
    if (devErr) { if (isMissing(devErr)) return json({ ok: false, error: 'AI alerts need the database update 20270113a.' }, 503); throw new Error(devErr.message); }
    if (!devs?.length) return json({ ok: true, devices: 0, sent: 0, gone: 0 });

    // Which venues each device covers. An office login: every venue it reaches today (so a venue
    // taken off someone stops alerting them at once).
    const covers: Record<string, string[]> = {};
    const userVenues: Record<string, string[]> = {};
    const userLevel: Record<string, string> = {};
    for (const d of devs as any[]) {
      if (d.app === 'manager') { covers[d.id] = UUID.test(String(d.location_id)) ? [d.location_id] : []; continue; }
      if (!userVenues[d.user_id]) {
        try {
          const reach = await officeVenues({ id: d.user_id });
          userVenues[d.user_id] = reach.ids;
          userLevel[d.user_id] = levelForOfficeRole(reach.role);
        } catch { userVenues[d.user_id] = []; }
      }
      covers[d.id] = userVenues[d.user_id];
    }
    const allIds = [...new Set(Object.values(covers).flat())].filter((x) => UUID.test(x));
    if (!allIds.length) return json({ ok: true, devices: devs.length, sent: 0, gone: 0 });

    const nowIso = new Date().toISOString();
    const [{ data: locs }, { data: offOrgs }, { data: items, error: itemErr }] = await Promise.all([
      ops.from('locations').select('id, org_id, is_demo').in('id', allIds),
      ops.from('ai_settings').select('org_id').eq('enabled', false),
      ops.from('ai_actions').select('id, location_id, agent, kind, title, why, created_at, expires_at, status, payload')
        .in('location_id', allIds).eq('status', 'pending').gt('expires_at', nowIso).order('created_at').limit(2000),
    ]);
    if (itemErr) throw new Error(itemErr.message);
    const off = new Set((offOrgs ?? []).map((r: any) => String(r.org_id)));
    const live = new Set((locs ?? []).filter((l: any) => l.is_demo !== true && !(l.org_id && off.has(String(l.org_id)))).map((l: any) => String(l.id)));
    const venueIds = allIds.filter((id) => live.has(id));
    const byVenue: Record<string, any[]> = {};
    for (const i of items ?? []) (byVenue[String((i as any).location_id)] ||= []).push(i);
    const withItems = venueIds.filter((id) => byVenue[id]?.length);
    if (!withItems.length) return json({ ok: true, devices: devs.length, sent: 0, gone: 0 });

    const venues = await readVenues(withItems);
    const names: Record<string, string> = {};
    const zones: Record<string, string> = {};
    for (const v of Object.values(venues) as any[]) { names[v.id] = v.name; zones[v.id] = v.clock?.timeZone; }
    const status = await venueOpen(withItems, zones);

    let sent = 0;
    const gone: string[] = [];
    const nowMs = Date.now();
    const work = (devs as any[]).map((d) => {
      const mine = (covers[d.id] || []).filter((id) => live.has(id)).flatMap((id) => byVenue[id] || []);
      const level = d.app === 'manager' ? 'view' : userLevel[d.user_id] || 'view';
      const plan = planAlert({ device: d, items: itemsForLevel(mine, level), venueStatus: status, names, nowMs });
      return plan ? { d, plan } : null;
    }).filter(Boolean) as { d: any; plan: any }[];

    for (let i = 0; i < work.length; i += 20) {
      await Promise.all(work.slice(i, i + 20).map(async ({ d, plan }) => {
        const r = await sendPush(
          { id: d.id, platform: d.platform, token: d.token, subscription: d.subscription, environment: d.environment || undefined, app: d.app === 'manager' ? 'manager' : 'staff' },
          { title: plan.title, body: plan.body, threadId: 'ai-todo', urgent: plan.urgent, data: { type: 'ai.todo', url: cleanOpenUrl(d.open_url), count: plan.count } },
        );
        if (r.ok) {
          sent++;
          await ops.from('ai_alert_devices').update({ last_sent_at: new Date().toISOString(), last_item_at: plan.newest }).eq('id', d.id);
        } else if (r.gone) {
          gone.push(d.id);
        } else {
          console.log('[ai-notify] not sent', d.id, r.status ?? '', r.skipped ?? '');
        }
      }));
    }
    if (gone.length) await ops.from('ai_alert_devices').delete().in('id', gone);
    return json({ ok: true, devices: devs.length, sent, gone: gone.length });
  } catch (e) {
    console.error('[ai-notify]', (e as Error)?.message);
    return json({ ok: false, error: 'AI alerts could not run just now.' }, 500);
  }
});
