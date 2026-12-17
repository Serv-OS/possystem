// supabase/functions/urbanpiper-connect/index.ts
//
// The UrbanPiper connection of one site, for the Back Office "3rd Party orders" page.
// POST { action, ops_location_id, ... }
//   status             -> { ok, status: { configured, connected, biz_id, store_ref, store, platforms,
//                         menu, stock, policy, paused, webhooks, last_order_at, events_waiting } }
//   connect            { biz_id, api_username?, api_key? }  saves the business id and, when given, the
//                      site's own API user and key (stored server side only, never returned; none =
//                      ServOS's partner key in the function secrets), then registers the webhooks
//   save_store         { name, address, city, zip, phone, email, timings: [{ day, slots: [{ start,
//                      end }] }], min_pickup_minutes, min_delivery_minutes, platforms } -> sends the
//                      store to UrbanPiper (confirmed later by callback: store.up_state)
//   set_policy         { platform_accepts?, auto_accept?, default_prep_minutes?, auto_print_receipt?,
//                      menu_ids?, alcohol_category_ids?, auto_menu? }
//   menu_refs          {} -> { ok, rows: [{ kind, name, ref, local_id }] } what the last menu push sent
//   register_webhooks  {} registers again (what does not fit UrbanPiper's 5 a minute waits for the
//                      reconcile run: webhooks.missing)
//   device_status      {} -> { ok, connected, auto_print_receipt, default_prep_minutes, paused, alerts } (a paired
//                      device of THIS site may call it; nothing secret)
//   disconnect         {} turns ordering off on the site's platforms, the webhooks off when no other
//                      site of the same business is connected, then forgets the connection
// connect refuses while the site has a HubRise connection, and a Biz Id another company uses.
// Who may call: a signed in Back Office user with access to the site, a super admin, or the service
// role (the hubrise-connect fence); device_status also a paired device of this site. Sentences in answers are for the screen.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { storePayload, CHANNEL_NAMES } from '../_shared/urbanpiper-map.ts';
import { requireUpAccess, registerWebhooks, connectionStatus, deviceAlerts, turnOffSite, UpUserError } from '../_shared/urbanpiper-sync.ts';
import { connectionFor, patchConnection, upClientFor, nowIso } from '../_shared/urbanpiper-ingest.ts';
import { cors, json, env, bodyLocation, errorAnswer } from '../_shared/urbanpiper-http.ts';

const SUPABASE_URL = env('SUPABASE_URL') ?? '';
const SERVICE_ROLE = env('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });

const trim = (v: unknown, max = 200) => (v == null ? '' : String(v).trim().slice(0, max));
const DAYS: Record<string, string> = {
  mon: 'mon', monday: 'mon', tue: 'tue', tues: 'tue', tuesday: 'tue', wed: 'wed', wednesday: 'wed',
  thu: 'thu', thur: 'thu', thurs: 'thu', thursday: 'thu', fri: 'fri', friday: 'fri',
  sat: 'sat', saturday: 'sat', sun: 'sun', sunday: 'sun',
};

/** The screen's timings to the opening hours shape storePayload reads. */
function weeklyOf(timings: unknown) {
  const weekly: Record<string, Array<{ open: string; close: string }>> = {};
  for (const t of (Array.isArray(timings) ? timings : [])) {
    const d = DAYS[String((t as any)?.day || '').trim().toLowerCase()];
    if (!d) continue;
    for (const s of ((t as any)?.slots || [])) {
      const open = trim(s?.start, 8), close = trim(s?.end, 8);
      if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(open) && /^\d{1,2}:\d{2}(:\d{2})?$/.test(close)) (weekly[d] ||= []).push({ open, close });
    }
  }
  return weekly;
}

const platformList = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map((p) => String(p || '').trim().toLowerCase()).filter((p) => /^[a-z0-9_]{2,40}$/.test(p)))];

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }
  const action = String(body?.action || '');
  const loc = bodyLocation(body);
  if (!action) return json({ error: 'action required' }, 400);
  if (!loc) return json({ error: 'ops_location_id required' }, 400);

  // device_status is the one action a paired device of THIS site may call (the POS reads it on start)
  const access = await requireUpAccess(sb, req, loc, SERVICE_ROLE, { device: action === 'device_status' });
  if (!access.ok) return json({ error: access.error }, access.status);

  try {
    switch (action) {
      case 'status': {
        const conn = await connectionFor(sb, loc);
        return json({ ok: true, status: await connectionStatus(sb, conn, env) });
      }

      case 'device_status': {
        // nothing secret: what the POS needs to behave (auto print, prep time, a pause)
        const conn = await connectionFor(sb, loc);
        return json({
          ok: true,
          connected: !!conn && conn.status === 'connected',
          auto_print_receipt: conn ? conn.auto_print_receipt !== false : false,
          default_prep_minutes: conn ? Number(conn.default_prep_minutes) || 0 : null,
          paused: conn?.paused || null,
          alerts: conn ? await deviceAlerts(sb, conn) : [],
        });
      }

      case 'menu_refs': {
        // what was last sent, one row per entity, with the site's own id (the refs CSV on the card)
        const conn = await connectionFor(sb, loc);
        const rows = Array.isArray(conn?.menu_refs?.rows) ? conn.menu_refs.rows : [];
        return json({ ok: true, rows });
      }

      case 'connect': {
        const bizId = trim(body?.biz_id, 40);
        if (!/^[0-9A-Za-z_-]{1,40}$/.test(bizId)) throw new UpUserError('Type the UrbanPiper business id (Biz Id).');
        const username = trim(body?.api_username, 120) || null;
        const key = trim(body?.api_key, 400) || null;
        if (!!username !== !!key) throw new UpUserError('Type both the API user name and the API key, or neither (then ServOS uses its own).');
        // one delivery app connection per site
        const { data: hr } = await sb.from('hubrise_connections').select('location_id').eq('location_id', loc).maybeSingle();
        if (hr) throw new UpUserError('Disconnect HubRise first. A site uses one delivery app connection.', 409);
        // an UrbanPiper business belongs to one company (review fault 7)
        const { data: here } = await sb.from('locations').select('org_id').eq('id', loc).maybeSingle();
        const { data: users } = await sb.from('urbanpiper_connections').select('location_id').eq('biz_id', bizId).limit(200);
        const others = (users || []).map((u: any) => String(u.location_id)).filter((id: string) => id !== loc);
        if (others.length) {
          const { data: orgs } = await sb.from('locations').select('id, org_id').in('id', others).limit(200);
          const foreign = (orgs || []).some((o: any) => String(o.org_id ?? '') !== String(here?.org_id ?? '')) || (orgs || []).length < others.length;
          if (!here?.org_id || foreign) throw new UpUserError('This UrbanPiper business is already connected to another company. Check the Biz Id.', 409);
        }
        const prev = await connectionFor(sb, loc);
        const row: Record<string, unknown> = {
          location_id: loc, biz_id: bizId, store_ref: prev?.store_ref || loc,
          api_username: username, api_key: key, status: 'connected', last_error: null,
          connected_by: access.kind === 'staff' ? access.userId : null, updated_at: nowIso(),
          ...(prev ? {} : { connected_at: nowIso() }),
        };
        const { error } = await sb.from('urbanpiper_connections').upsert(row, { onConflict: 'location_id' });
        if (error) throw new Error(`The connection could not be saved: ${error.message || error}`);
        const conn = await connectionFor(sb, loc);
        let webhooks: any = null;
        try { webhooks = await registerWebhooks(sb, conn, env); }
        catch (e) { webhooks = { ok: false, error: e instanceof Error ? e.message : String(e) }; }
        return json({ ok: true, webhooks: { ok: !!webhooks?.ok, missing: webhooks?.missing || [], error: webhooks?.error || null }, status: await connectionStatus(sb, await connectionFor(sb, loc), env) });
      }

      case 'save_store': {
        const conn = await connectionFor(sb, loc);
        if (!conn) throw new UpUserError('Connect this site to UrbanPiper first.');
        const settings = {
          name: trim(body?.name, 120), address: trim(body?.address, 300), city: trim(body?.city, 80), zip: trim(body?.zip, 20),
          phone: trim(body?.phone, 40), email: trim(body?.email, 200),
          timings: Array.isArray(body?.timings) ? body.timings : [],
          min_pickup_minutes: Number.isFinite(Number(body?.min_pickup_minutes)) ? Math.max(0, Math.round(Number(body.min_pickup_minutes))) : null,
          min_delivery_minutes: Number.isFinite(Number(body?.min_delivery_minutes)) ? Math.max(0, Math.round(Number(body.min_delivery_minutes))) : null,
          platforms: platformList(body?.platforms),
        };
        const unknown = settings.platforms.filter((p) => !CHANNEL_NAMES[p]);
        const { store, warnings } = storePayload(
          { id: conn.store_ref, name: settings.name, city: settings.city, address: { line1: settings.address, postcode: settings.zip }, phone: settings.phone || null, opening_hours: { weekly: weeklyOf(settings.timings) } },
          {
            platforms: settings.platforms,
            ...(settings.min_pickup_minutes != null ? { minPickupMinutes: settings.min_pickup_minutes } : {}),
            ...(settings.min_delivery_minutes != null ? { minDeliveryMinutes: settings.min_delivery_minutes } : {}),
            notificationEmails: settings.email ? [settings.email] : [],
          },
        );
        // what was typed is kept, sent or not, so the form shows it again
        await patchConnection(sb, loc, { store: { ...(conn.store || {}), ...settings } });
        const blocking = warnings.filter((w: any) => ['store_ref', 'store_details', 'store_platforms'].includes(w.code));
        if (unknown.length) blocking.push({ code: 'store_platforms', message: `UrbanPiper does not know ${unknown.join(', ')}.` });
        if (blocking.length) return json({ ok: false, error: blocking[0].message, warnings }, 400);
        const res = await upClientFor(conn, env).upsertStores([store]);
        const ref = String(res?.reference || res?.reference_id || '') || null;
        if (ref) await sb.from('urbanpiper_requests').insert({ reference_id: ref, location_id: loc, biz_id: conn.biz_id, kind: 'store', status: 'waiting', payload: { stores: [store] }, sent_at: nowIso() });
        await patchConnection(sb, loc, { store_state: 'sending', store_error: null, store_pushed_at: nowIso() });
        return json({ ok: true, request_id: ref, warnings });
      }

      case 'set_policy': {
        const conn = await connectionFor(sb, loc);
        if (!conn) throw new UpUserError('Connect this site to UrbanPiper first.');
        const patch: Record<string, unknown> = {};
        if (body?.platform_accepts && typeof body.platform_accepts === 'object' && !Array.isArray(body.platform_accepts)) {
          const pa: Record<string, boolean> = {};
          for (const [k, v] of Object.entries(body.platform_accepts)) if (typeof v === 'boolean' && /^[a-z0-9_]{2,40}$/.test(k.toLowerCase())) pa[k.toLowerCase()] = v;
          patch.platform_accepts = pa;
        }
        if (body?.default_prep_minutes != null) {
          const n = Math.round(Number(body.default_prep_minutes));
          if (!Number.isFinite(n) || n < 0 || n > 240) throw new UpUserError('Prep time must be 0 to 240 minutes.');
          patch.default_prep_minutes = n;
        }
        if (body?.auto_accept && typeof body.auto_accept === 'object' && !Array.isArray(body.auto_accept)) {
          const aa: Record<string, boolean> = {};
          for (const [k, v] of Object.entries(body.auto_accept)) if (typeof v === 'boolean' && /^[a-z0-9_]{2,40}$/.test(k.toLowerCase())) aa[k.toLowerCase()] = v;
          patch.auto_accept = aa;
        }
        if (typeof body?.auto_print_receipt === 'boolean') patch.auto_print_receipt = body.auto_print_receipt;
        if (typeof body?.auto_menu === 'boolean') patch.auto_menu = body.auto_menu;
        if (Array.isArray(body?.menu_ids)) patch.menu_ids = body.menu_ids.map((x: unknown) => String(x)).filter(Boolean);
        if (body?.alcohol_category_ids === null) patch.alcohol_category_ids = null;
        else if (Array.isArray(body?.alcohol_category_ids)) patch.alcohol_category_ids = body.alcohol_category_ids.map((x: unknown) => String(x)).filter(Boolean);
        if (Object.keys(patch).length) await patchConnection(sb, loc, patch);
        return json({ ok: true, status: await connectionStatus(sb, await connectionFor(sb, loc), env) });
      }

      case 'register_webhooks': {
        const conn = await connectionFor(sb, loc);
        if (!conn) throw new UpUserError('Connect this site to UrbanPiper first.');
        const w = await registerWebhooks(sb, conn, env);
        return json({ ok: !!w.ok, webhooks: { ok: !!w.ok, registered_at: w.registered_at || null, missing: w.missing || [], error: w.error || null } });
      }

      case 'disconnect': {
        // ordering off on the platforms first, our webhooks off when no other site of the business
        // is connected, then the connection is forgotten
        const conn = await connectionFor(sb, loc);
        const off = conn ? await turnOffSite(sb, conn, env) : null;
        return json({ ok: true, ...(off ? { store_off: off.store_off, problems: off.problems } : {}) });
      }

      default:
        return json({ error: `unknown action: ${action}` }, 400);
    }
  } catch (e) {
    return errorAnswer(e, 500);
  }
});
