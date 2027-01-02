// supabase/functions/ai-device-doctor/index.ts
//
// 5.12.226: THE DEVICE DOCTOR (Peter's AI plan). Every 10 minutes it looks at each venue's printers,
// POS and kitchen screens and, where the venue has UniFi connected, its network:
//   - a printer that stopped answering: if UniFi sees its hardware address (MAC) at a NEW address,
//     it suggests "Kitchen printer moved from 10.0.0.104 to 10.0.0.112" (Yes updates the POS); if
//     UniFi cannot see it, a note to check its power and cable;
//   - tickets that gave up while it was away: a reprint suggestion, once it prints again;
//   - stop it happening again: "Keep the Kitchen printer at 10.0.0.112" (Yes asks UniFi);
//   - an access point, switch or gateway UniFi has lost; a POS on weak WiFi; a POS or kitchen screen
//     still on an old version of the app half an hour after a release.
// It learns each printer's MAC from UniFi while the printer is working (the client at its address).
//
// 5.12.227 SELF HEAL (Peter: "the device doctor should be part of the POS under status so it can self
// heal and you can see that"). At the company's level 'heal' (the default; ai_agent_settings) ONE fix
// runs by itself: a printer that moved address, and only when the doctor is SURE (deviceDoctor.js
// sureMove: its learned MAC at exactly one new address in UniFi, failing at the old one, the new
// address no other printer's). It runs through the same executor as a manager's Yes
// (deviceDoctorExec.ts runDoctorAction, every check made again) and writes an ai_actions row
// (decided_by_name 'Device doctor (automatic)'), so the audit log and the POS Status show it.
// Everything else still waits for a Yes: stuck tickets (a reprint can send food twice), keeping the
// address fixed in UniFi, notes. At 'suggest' everything waits for a Yes (5.12.226).
// Apart from that one fix it writes only its own notes: a printer's learned MAC
// (device_doctor_printers), the venue's last check (device_doctor_state), its suggestions, and
// closing its own items when the problem clears by itself.
// No AI model is called (plain rules, _shared/deviceDoctor.js): it costs nothing.
//
// UniFi is asked as little as possible: the connected clients only when a printer with a known MAC is
// down, or every 30 minutes for the network check (access points, weak WiFi, learning MACs). One
// venue's UniFi failing (api.ui.com is flaky) never stops the others.
//
//   POST { action: 'cron' }                       pg_cron job 'ai-device-doctor' every 10 minutes,
//                                                 header x-cron-key (vault secret
//                                                 ai_device_doctor_cron_key, checked by
//                                                 public.ai_device_doctor_cron_ok), or the service role.
//   POST { action: 'run', ops_location_id, pin? } a check now: a manager or owner, or the POS itself
//                                                 (Status, Check now). Once a minute per venue.
//   POST { action: 'status', ops_location_id }    5.12.227: the POS Status drawer's Device doctor
//                                                 section (a POS paired to the venue, no PIN needed:
//                                                 read only), or a Back Office login of the venue.
//
// Demo venues are left out of the cron. A company that switched AI off (ai_settings.enabled) or this
// agent off (ai_agent_settings 'device_doctor' autonomy 'off') is left out.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { aiCallerTools, type Venue } from '../_shared/aiCaller.ts';
import { CRON_KEY_HEADER, isServiceRoleBearer } from '../_shared/cronKey.js';
import { runDoctorAction } from '../_shared/deviceDoctorExec.ts';
import { usableBinding, unifiFor, readClients, readNetDevices, readKnownHistory, BINDING_COLS } from '../_shared/unifiClassic.ts';
import {
  DOCTOR_AGENT, diagnoseVenue, needsClients, networkDue, expiresAt, COOL_OFF_MS, STUCK_WINDOW_MS, HEARTBEAT_FRESH_MS,
  doctorAutonomyOf, healPlan, healRow, statusView, checkNowWait, AUTONOMY_WORDS,
  healthWithJobs, needsHistory, printerState, stuckJobs,
} from '../_shared/deviceDoctor.js';
import { itemsForLevel } from '../_shared/aiActions.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
// The web app's address: its /version.json is the version every POS should be on (UpdateGuard).
const APP_URL = (Deno.env.get('APP_URL') || 'https://app.serv-os.app').replace(/\/+$/, '');
const ops = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
const platform = createClient(Deno.env.get('PLATFORM_SUPABASE_URL') ?? '', Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });
const { whoIsAsking, readVenues } = aiCallerTools({ ops, platform, serviceRole: SERVICE_ROLE });

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PARALLEL = 4;
const TICK_BUDGET_MS = 100000;   // no new venue is started after this; the rest go first next tick
const isMissingTable = (e: any) => !!e && /42P01|42703|PGRST204|PGRST205|does not exist|Could not find the/i.test(`${e.code || ''} ${e.message || ''}`);
const NEEDS_UPDATE = 'The Device doctor needs the database update 20270110a. Nothing was run.';

async function deployedVersion(): Promise<string | null> {
  try {
    const r = await fetch(`${APP_URL}/version.json?t=${Date.now()}`, { signal: AbortSignal.timeout(5000), headers: { 'Cache-Control': 'no-store' } });
    if (!r.ok) return null;
    const j = await r.json().catch(() => null);
    return /^\d+\.\d+\.\d+$/.test(String(j?.version || '')) ? String(j.version) : null;
  } catch {
    return null;
  }
}

// Companies that switched AI off, or this agent off; and each company's level for this agent
// (5.12.227: nothing stored is 'heal').
async function agentLevels(): Promise<{ off: Set<string>; level: Record<string, string> }> {
  const off = new Set<string>();
  const level: Record<string, string> = {};
  const [{ data: s }, { data: a, error: aErr }] = await Promise.all([
    ops.from('ai_settings').select('org_id, enabled').eq('enabled', false),
    ops.from('ai_agent_settings').select('org_id, autonomy').eq('agent', DOCTOR_AGENT),
  ]);
  for (const r of s ?? []) off.add(String((r as any).org_id));
  if (!aErr) {
    for (const r of a ?? []) {
      const l = doctorAutonomyOf((r as any).autonomy);
      level[String((r as any).org_id)] = l;
      if (l === 'off') off.add(String((r as any).org_id));
    }
  }
  return { off, level };
}
const levelFor = (levels: { level: Record<string, string> }, orgId: string | null) => doctorAutonomyOf(orgId ? levels.level[String(orgId)] : null);

const groupBy = (rows: any[], key = 'location_id') => {
  const m: Record<string, any[]> = {};
  for (const r of rows ?? []) (m[String(r[key])] ||= []).push(r);
  return m;
};

// 5.12.358: each printer's latest done and latest failed print job (the truth about whether it
// prints; printer_health is not written by the Sunmi print path). Two small reads per printer on
// the (location_id, printer_id, created_at) index. A failed read leaves that printer to its health row.
const DONE_LOOKBACK_MS = 14 * 24 * 3600000;
const FAILED_LOOKBACK_MS = 24 * 3600000;
const LAST_JOB_COLS = 'printer_id, printer_ip, processed_at, created_at, error_message, error';
async function readLastJobs(printers: any[]) {
  const nowMs = Date.now();
  const out: Record<string, Record<string, { done: any; failed: any }>> = {};
  await Promise.all((printers ?? []).filter((p: any) => p?.id && p?.location_id).map(async (p: any) => {
    const [d, f] = await Promise.all([
      ops.from('print_jobs').select(LAST_JOB_COLS).eq('location_id', p.location_id).eq('printer_id', p.id).eq('status', 'done')
        .gte('created_at', new Date(nowMs - DONE_LOOKBACK_MS).toISOString()).order('created_at', { ascending: false }).limit(1),
      ops.from('print_jobs').select(LAST_JOB_COLS).eq('location_id', p.location_id).eq('printer_id', p.id).in('status', ['failed', 'failed_permanent'])
        .gte('created_at', new Date(nowMs - FAILED_LOOKBACK_MS).toISOString()).order('created_at', { ascending: false }).limit(1),
    ]);
    (out[String(p.location_id)] ||= {})[String(p.id)] = { done: d.error ? null : (d.data?.[0] ?? null), failed: f.error ? null : (f.data?.[0] ?? null) };
  }));
  return out;
}

const lastDoneMsOf = (lastJobs: Record<string, { done: any }> = {}) => {
  const m: Record<string, number> = {};
  for (const [id, j] of Object.entries(lastJobs)) {
    const t = Date.parse(j?.done?.processed_at || j?.done?.created_at || '');
    if (Number.isFinite(t)) m[id] = t;
  }
  return m;
};

// Everything the doctor reads for these venues, in one read per table.
async function readAll(ids: string[]) {
  const nowMs = Date.now();
  const since = new Date(nowMs - STUCK_WINDOW_MS).toISOString();
  const fresh = new Date(nowMs - HEARTBEAT_FRESH_MS * 2).toISOString();
  const cool = new Date(nowMs - COOL_OFF_MS).toISOString();
  const [printers, macs, health, jobs, beats, binds, state, pending, recent] = await Promise.all([
    ops.from('printers').select('id, location_id, name, connection, ip, port').in('location_id', ids).order('id').limit(1000),
    ops.from('device_doctor_printers').select('printer_id, location_id, mac').in('location_id', ids).limit(1000),
    ops.from('printer_health').select('printer_id, location_id, status, last_success_at, last_error_at, last_error').in('location_id', ids).limit(1000),
    ops.from('print_jobs').select('id, location_id, printer_id, job_type, status, attempts, max_attempts, created_at, printed_at, dismissed_at, error_message, error, metadata')
      .in('location_id', ids).in('status', ['failed_permanent', 'failed']).gte('created_at', since).is('dismissed_at', null).order('created_at').limit(1000),
    ops.from('device_heartbeats').select('device_id, location_id, device_name, role, last_seen, version, ip_hint').in('location_id', ids).gte('last_seen', fresh).limit(1000),
    ops.from('wifi_unifi_bindings').select(BINDING_COLS).in('location_id', ids),
    ops.from('device_doctor_state').select('location_id, last_run_at, network_checked_at, summary').in('location_id', ids),
    ops.from('ai_actions').select('id, location_id, kind, target_key, payload, status, created_at').in('location_id', ids).eq('agent', DOCTOR_AGENT).eq('status', 'pending').limit(1000),
    ops.from('ai_actions').select('location_id, kind, target_key, status, decided_at, finished_at, decided_by_kind').in('location_id', ids).eq('agent', DOCTOR_AGENT).neq('status', 'pending').gte('created_at', cool).limit(1000),
  ]);
  const err = printers.error || macs.error || state.error || pending.error;
  if (err) { if (isMissingTable(err)) throw Object.assign(new Error(NEEDS_UPDATE), { needsUpdate: true }); throw new Error(err.message); }
  for (const r of [health, jobs, beats, binds, recent]) if (r.error) throw new Error(r.error.message);
  // The learned hardware addresses live in their own table (service role only): a browser can
  // never set the MAC that decides where a printer is looked for.
  const macOf: Record<string, string> = {};
  for (const m of macs.data ?? []) macOf[`${(m as any).location_id}|${(m as any).printer_id}`] = (m as any).mac;
  const withMac = (printers.data ?? []).map((p: any) => ({ ...p, mac: macOf[`${p.location_id}|${p.id}`] || null }));
  const lastJobs = await readLastJobs(withMac);
  const printersBy = groupBy(withMac);
  const healthBy = groupBy(health.data ?? []);
  const trueHealth: Record<string, any[]> = {};
  for (const loc of new Set([...Object.keys(printersBy), ...Object.keys(healthBy)])) {
    trueHealth[loc] = healthWithJobs({ printers: printersBy[loc] || [], health: healthBy[loc] || [], lastJobs: lastJobs[loc] || {} });
  }
  return {
    lastDone: Object.fromEntries(Object.entries(lastJobs).map(([loc, lj]) => [loc, lastDoneMsOf(lj)])),
    printers: printersBy, health: trueHealth, jobs: groupBy(jobs.data ?? []),
    beats: groupBy(beats.data ?? []), binds: Object.fromEntries((binds.data ?? []).map((b: any) => [String(b.location_id), b])),
    state: Object.fromEntries((state.data ?? []).map((s: any) => [String(s.location_id), s])),
    pending: groupBy(pending.data ?? []), recent: groupBy(recent.data ?? []),
  };
}

// One venue. Never throws: a failure is answered in its result.
async function checkVenue(venue: Venue, all: any, deployed: string | null, { force = false, level = 'heal' } = {}) {
  const id = venue.id;
  const nowMs = Date.now();
  const out: any = { venue: id, proposed: 0, cleared: 0, learned: 0, healed: 0 };
  try {
    const st = all.state[id] || null;
    const printers = all.printers[id] || [];
    const health = all.health[id] || [];
    const jobs = all.jobs[id] || [];
    const binding = all.binds[id] || null;
    const hasUnifi = usableBinding(binding);
    const netDue = force || networkDue(st?.network_checked_at, nowMs);

    // UniFi only when there is something to learn or a problem, or the network check is due.
    let clients: any[] | null = null; let devices: any[] | null = null; let unifiError: string | null = null;
    if (hasUnifi && needsClients({ printers, health, jobs, netDue, nowMs })) {
      const api = await unifiFor(binding);
      if (!api) unifiError = 'The UniFi key could not be read';
      else {
        const c = await readClients(api);
        if (c.ok) clients = c.clients; else unifiError = c.error;
        if (netDue && c.ok) {
          const d = await readNetDevices(api);
          if (d.ok) devices = d.devices; else unifiError = d.error;
        }
      }
    }

    // 5.12.358: a printer that went away before its hardware address was learned is looked for in
    // UniFi's history (only then, only when the clients were read this run).
    let known: any[] | null = null;
    const lastDone = all.lastDone?.[id] || {};
    if (clients) {
      const states: Record<string, any> = {};
      const hById = new Map(health.map((h: any) => [String(h.printer_id), h]));
      for (const p of printers) states[p.id] = printerState({ printer: p, health: hById.get(String(p.id)) || null, stuck: stuckJobs(jobs, p.id, nowMs), nowMs });
      if (needsHistory({ printers, states, lastDone })) {
        const api = await unifiFor(binding);
        const k = api ? await readKnownHistory(api) : null;
        if (k?.ok) known = k.clients;
      }
    }

    const diag = diagnoseVenue({
      venue: { id, name: venue.name, timeZone: venue.clock.timeZone }, printers, health, jobs,
      unifi: { clients, devices }, hasUnifi, heartbeats: all.beats[id] || [], deployed, history: { known, lastDone },
      staleSince: st?.summary?.stale_since || {}, pending: all.pending[id] || [], recent: all.recent[id] || [], nowMs,
    });

    // The printer's hardware address, learned while it prints (only where none is stored yet).
    for (const l of diag.learn) {
      const { data } = await ops.from('device_doctor_printers').upsert(
        { printer_id: l.printer_id, location_id: id, mac: l.mac, learned_ip: l.ip, learned_at: new Date().toISOString() },
        { onConflict: 'printer_id' },   // only reached when none is stored for this venue's printer
      ).select('printer_id');
      out.learned += (data ?? []).length;
    }

    // Its own items that cleared by themselves (or that a newer finding replaces): closed, kept in the log.
    for (const c of diag.clears) {
      const { data } = await ops.from('ai_actions').update({ status: 'expired', finished_at: new Date().toISOString(), result: { ok: true, cleared: true, error: c.why } })
        .eq('id', c.id).eq('status', 'pending').select('id');
      out.cleared += (data ?? []).length;
    }

    // 5.12.227: what the doctor fixes by itself (only a printer move it is SURE of, at 'heal').
    const plan = healPlan({ autonomy: level, proposals: diag.proposals, printers, states: diag.states, clients, recent: all.recent[id] || [], nowMs });
    const toSuggest = [...plan.suggest];
    for (const p of plan.heal) {
      const healed = await healOne(venue, p, nowMs);
      if (healed === 'not_started') toSuggest.push(p);   // the row could not be written (20270111a not run): a suggestion instead
      else if (healed === 'done') out.healed += 1;
    }

    // The suggestions. One at a time so one already waiting (the unique index) never stops the rest.
    for (const p of toSuggest) {
      const { error } = await ops.from('ai_actions').insert({
        org_id: venue.orgId, location_id: id, agent: DOCTOR_AGENT, kind: p.kind, target_key: p.target_key,
        title: p.title, why: p.why, payload: p.payload, status: 'pending', expires_at: expiresAt(p, nowMs),
      });
      if (!error) out.proposed += 1;
      else if (String((error as any).code) !== '23505') console.error('[ai-device-doctor] item', id, p.kind, error.message);
    }

    const nowIso = new Date().toISOString();
    await ops.from('device_doctor_state').upsert({
      location_id: id, org_id: venue.orgId, last_run_at: nowIso,
      ...(hasUnifi && netDue ? { network_checked_at: nowIso } : {}),
      unifi_error: unifiError, summary: { ...diag.summary, stale_since: diag.staleSince }, updated_at: nowIso,
    }, { onConflict: 'location_id' });
    out.summary = diag.summary;
    if (unifiError) out.unifi_error = unifiError;
    return out;
  } catch (e) {
    console.error('[ai-device-doctor]', id, (e as Error)?.message);
    return { ...out, error: (e as Error)?.message || 'failed' };
  }
}

// One self heal: the audit row first (approved, by 'Device doctor (automatic)'), then the same
// executor a manager's Yes runs (every check made again, UniFi asked again), then its outcome.
async function healOne(venue: Venue, p: any, nowMs: number): Promise<'done' | 'failed' | 'not_started'> {
  const { data: row, error } = await ops.from('ai_actions').insert(healRow(p, { orgId: venue.orgId, locationId: venue.id, nowMs }))
    .select('id, org_id, location_id, agent, kind, target_key, payload, status').maybeSingle();
  if (error || !row) {
    if (error) console.error('[ai-device-doctor] heal row', venue.id, error.message);
    return 'not_started';
  }
  let outcome: { status: string; result: any };
  try {
    outcome = await runDoctorAction(ops, row, { timeZone: venue.clock.timeZone });
  } catch (e) {
    console.error('[ai-device-doctor] heal', venue.id, (e as Error)?.message);
    outcome = { status: 'failed', result: { ok: false, unknown: true, error: 'The Device doctor could not finish this. Check the printer in Back Office, Printers.' } };
  }
  await ops.from('ai_actions').update({ status: outcome.status, result: outcome.result, finished_at: new Date().toISOString() })
    .eq('id', row.id).eq('status', 'approved');
  return outcome.status === 'done' ? 'done' : 'failed';
}

const ITEM_COLS = 'id, agent, kind, target_key, title, why, payload, status, created_at, expires_at, decided_by_name, decided_by_kind, decided_at, finished_at, result';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: any; try { body = await req.json(); } catch { body = {}; }
  const action = String(body?.action || '');

  try {
    // ── the cron: every venue with printers, screens or UniFi ───────────────────────────────
    if (action === 'cron') {
      const service = isServiceRoleBearer(req.headers.get('Authorization'), SERVICE_ROLE);
      const key = String(req.headers.get(CRON_KEY_HEADER) ?? '').trim();
      if (!service) {
        // Fails closed: no key, a wrong key, or no check function (the SQL not run) is refused.
        if (!key) return json({ error: 'not authorised' }, 401);
        const { data: okKey, error } = await ops.rpc('ai_device_doctor_cron_ok', { p_key: key });
        if (error || okKey !== true) return json({ error: 'not authorised' }, 403);
      }
      const started = Date.now();
      const fresh = new Date(started - HEARTBEAT_FRESH_MS * 2).toISOString();
      const [{ data: pl }, { data: hb }, { data: bd }] = await Promise.all([
        ops.from('printers').select('location_id').limit(1000),
        ops.from('device_heartbeats').select('location_id').gte('last_seen', fresh).limit(1000),
        ops.from('wifi_unifi_bindings').select('location_id').limit(1000),
      ]);
      const candidates = [...new Set([...(pl ?? []), ...(hb ?? []), ...(bd ?? [])].map((r: any) => String(r.location_id)).filter((x) => UUID.test(x)))];
      if (!candidates.length) return json({ ok: true, venues: 0, results: [] });
      const [{ data: locs }, levels] = await Promise.all([ops.from('locations').select('id, org_id, is_demo').in('id', candidates), agentLevels()]);
      const off = levels.off;
      const ids = (locs ?? []).filter((l: any) => l.is_demo !== true && !(l.org_id && off.has(String(l.org_id)))).map((l: any) => String(l.id));
      if (!ids.length) return json({ ok: true, venues: 0, results: [] });

      let all: any;
      try { all = await readAll(ids); } catch (e) { if ((e as any)?.needsUpdate) return json({ ok: false, error: NEEDS_UPDATE }, 503); throw e; }
      const [venues, deployed] = await Promise.all([readVenues(ids), deployedVersion()]);
      // The venues checked longest ago first: a tick that runs out of time leaves the newest.
      const order = [...ids].sort((a, b) => String(all.state[a]?.last_run_at || '').localeCompare(String(all.state[b]?.last_run_at || '')));
      const results: any[] = [];
      for (let i = 0; i < order.length; i += PARALLEL) {
        if (Date.now() - started > TICK_BUDGET_MS) { results.push({ deferred: order.length - i }); break; }
        results.push(...await Promise.all(order.slice(i, i + PARALLEL).map((id) => checkVenue(venues[id], all, deployed, { level: levelFor(levels, venues[id]?.orgId) }))));
      }
      return json({ ok: true, venues: ids.length, deployed, results });
    }

    // ── a manager or owner asks for a check now ─────────────────────────────────────────────
    if (action === 'run') {
      const loc = typeof body?.ops_location_id === 'string' ? body.ops_location_id.trim() : '';
      if (!UUID.test(loc)) return json({ error: 'Say which venue.' }, 400);
      const pin = body?.pin != null ? String(body.pin).trim() : '';
      // 5.12.227: the POS itself may ask (Status, Check now), for its own venue only.
      const who = await whoIsAsking(req, loc, pin, { what: 'the device check', levelNeeded: false, posWithoutPin: true });
      if (!who.ok) return who.res;
      if (!who.caller.mayApprove && !who.caller.pos) return json({ error: 'A manager or owner can ask for a device check.' }, 403);
      const venue = (await readVenues([loc]))[loc];
      const levels = await agentLevels();
      if (venue.orgId && levels.off.has(String(venue.orgId))) return json({ error: 'The Device doctor is switched off for your company.' }, 403);
      // Once a minute per venue (the last check by anyone counts, the cron's too).
      const { data: st } = await ops.from('device_doctor_state').select('last_run_at').eq('location_id', loc).maybeSingle();
      const wait = checkNowWait((st as any)?.last_run_at, Date.now());
      if (wait > 0) return json({ error: `The doctor checked a moment ago. Try again in ${wait} second${wait === 1 ? '' : 's'}.`, wait }, 429);
      let all: any;
      try { all = await readAll([loc]); } catch (e) { if ((e as any)?.needsUpdate) return json({ error: NEEDS_UPDATE }, 503); throw e; }
      const r = await checkVenue(venue, all, await deployedVersion(), { force: true, level: levelFor(levels, venue.orgId) });
      if (r.error) return json({ error: 'The device check could not finish just now. Try again in a minute.' }, 502);
      return json({ ok: true, proposed: r.proposed, cleared: r.cleared, healed: r.healed, summary: r.summary, ...(r.unifi_error ? { unifi: 'UniFi could not be read just now.' } : {}) });
    }

    // ── 5.12.227: the POS Status drawer (read only) ──────────────────────────────────────────
    if (action === 'status') {
      const loc = typeof body?.ops_location_id === 'string' ? body.ops_location_id.trim() : '';
      if (!UUID.test(loc)) return json({ error: 'Say which venue.' }, 400);
      const pin = body?.pin != null ? String(body.pin).trim() : '';
      // A POS paired to THIS venue (no PIN: read only), a Manager app with a PIN, or a Back Office
      // login that reaches the venue. Every read below is fenced to loc.
      const who = await whoIsAsking(req, loc, pin, { what: 'the Device doctor', levelNeeded: false, posWithoutPin: true });
      if (!who.ok) return who.res;
      if (!who.caller.allowed.includes(loc)) return json({ error: 'That venue is not one of yours.' }, 403);
      const venue = (await readVenues([loc]))[loc];
      const levels = await agentLevels();
      const since = new Date(Date.now() - 24 * 3600000).toISOString();
      const fresh = new Date(Date.now() - STUCK_WINDOW_MS).toISOString();
      const [printers, health, jobs, state, bind, pend, hist] = await Promise.all([
        ops.from('printers').select('id, location_id, name, connection, ip, port').eq('location_id', loc).order('id').limit(200),
        ops.from('printer_health').select('printer_id, location_id, status, last_success_at, last_error_at, last_error').eq('location_id', loc).limit(200),
        ops.from('print_jobs').select('id, location_id, printer_id, job_type, status, attempts, max_attempts, created_at, printed_at, dismissed_at, error_message, error')
          .eq('location_id', loc).in('status', ['failed_permanent', 'failed']).gte('created_at', fresh).is('dismissed_at', null).order('created_at').limit(500),
        ops.from('device_doctor_state').select('location_id, last_run_at, network_checked_at, unifi_error, summary').eq('location_id', loc).maybeSingle(),
        ops.from('wifi_unifi_bindings').select('location_id').eq('location_id', loc).limit(1),
        ops.from('ai_actions').select(ITEM_COLS).eq('location_id', loc).eq('agent', DOCTOR_AGENT).eq('status', 'pending').gt('expires_at', new Date().toISOString()).order('created_at').limit(50),
        ops.from('ai_actions').select(ITEM_COLS).eq('location_id', loc).eq('agent', DOCTOR_AGENT).in('status', ['done', 'failed', 'expired']).gte('created_at', since).order('created_at', { ascending: false }).limit(30),
      ]);
      if (state.error && isMissingTable(state.error)) return json({ ok: true, needs_update: true });
      for (const r of [printers, health, jobs, pend, hist]) if (r.error) throw new Error(r.error.message);
      // 5.12.358: the print jobs say whether each printer prints, not printer_health alone.
      const lastJobs = (await readLastJobs(printers.data ?? []))[loc] || {};
      const view = statusView({
        state: state.data || null, printers: printers.data ?? [], health: healthWithJobs({ printers: printers.data ?? [], health: health.data ?? [], lastJobs }), jobs: jobs.data ?? [],
        pending: itemsForLevel(pend.data, who.caller.level), history: itemsForLevel(hist.data, who.caller.level),   // 5.12.311: the pay rule, as every list of items
        hasBinding: (bind.data ?? []).length > 0,
        autonomy: venue.orgId ? levels.level[String(venue.orgId)] : null, nowMs: Date.now(), timeZone: venue.clock.timeZone,
      });
      if (venue.orgId && levels.off.has(String(venue.orgId))) { view.level = 'off'; view.level_words = AUTONOMY_WORDS.off; }
      return json({ ok: true, may_approve: who.caller.mayApprove, check_in: checkNowWait(state.data?.last_run_at, Date.now()), ...view });
    }

    return json({ error: `unknown action: ${action}` }, 400);
  } catch (e) {
    console.error('[ai-device-doctor]', (e as Error)?.message);
    return json({ error: 'The device check could not run just now.' }, 500);
  }
});
