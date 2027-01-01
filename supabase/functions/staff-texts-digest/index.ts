// supabase/functions/staff-texts-digest/index.ts
//
// 5.12.357 STAFF SHIFT TEXTS, ONE A DAY (1 Jan 2027, from the Twilio bill). pg_cron posts here every 15
// minutes (public.staff_texts_digest_run, migration 20270216a) with its vault key (staff_texts_cron_key).
//
// Reads the waiting lines (wf_staff_text_queue, written by _shared/staffNotify.ts when a shift is more
// than 24 hours away and the person's app alert did not reach them). A person is due when the 6pm of any
// line of theirs has come on the site's clock, or any line's shift is now within 24 hours. A due person
// gets ONE text with every waiting line of theirs (newest line per topic; an open shift someone took, or
// one taken off the rota, left out; anything whose shift has started left out). The app alert is tried
// first again (they may have the app by now): if it reaches them, no text. The rules are one copy in
// _shared/staffTextDigest.js. Each person's lines are taken first (waiting -> sending), so a line is never
// sent twice, and a leaver or someone on hold since is not texted; the number used is theirs as it is now.
//
//   POST (no body)  header x-cron-key: <the vault key>, or the service role bearer
//   answers { ok, people, texted, pushed, dropped, failed }
//
// ⚠ Edge functions deploy MANUALLY:
//   npx supabase functions deploy staff-texts-digest --project-ref tbetcegmszzotrwdtqhi --no-verify-jwt

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { CRON_KEY_HEADER, isServiceRoleBearer } from '../_shared/cronKey.js';
import { cronAccess } from '../_shared/stockNotifyRules.js';
import { personDue, newestPerTopic, stillWorthSending, digestText } from '../_shared/staffTextDigest.js';
import { pushStaff } from '../_shared/staffNotify.ts';
import { toE164 } from '../_shared/regionPack.js';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-key' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const MAX_ROWS = 3000;
const MAX_PEOPLE = 100;
const AT_ONCE = 5;
const PUSH_CAP_MS = 3000;

async function sendText(to: string, message: string, locationId: string, ref: string | null): Promise<boolean> {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/send-sms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SERVICE_ROLE}` },
      body: JSON.stringify({ to, message, location_id: locationId, type: 'rota_notification', reference_id: ref }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function finish(ids: number[], status: 'sent' | 'pushed' | 'dropped' | 'failed', from: 'waiting' | 'sending' = 'sending') {
  if (!ids.length) return;
  const { error } = await sb.from('wf_staff_text_queue').update({ status, done_at: new Date().toISOString() }).in('id', ids).eq('status', from);
  if (error) console.error(`[staff-texts-digest] mark ${status}: ${error.message}`);
}

/** Take these lines for this run (waiting -> sending). Only the ones this run took come back, so two runs
 *  never send the same line, and a run that stops half way never sends it twice. */
async function claim(ids: number[]): Promise<Set<number>> {
  if (!ids.length) return new Set();
  const { data, error } = await sb.from('wf_staff_text_queue').update({ status: 'sending', claimed_at: new Date().toISOString() }).in('id', ids).eq('status', 'waiting').select('id');
  if (error) { console.error(`[staff-texts-digest] claim: ${error.message}`); return new Set(); }
  return new Set((data ?? []).map((r: any) => Number(r.id)));
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  const service = isServiceRoleBearer(req.headers.get('Authorization'), SERVICE_ROLE);
  const key = String(req.headers.get(CRON_KEY_HEADER) ?? '').trim();
  const check = !service && key ? await sb.rpc('staff_texts_cron_ok', { p_key: key }) : null;
  const access = cronAccess({ service, key, check: check ? { data: check.data, error: check.error } : null });
  if (!access.ok) return json({ error: access.reason }, access.status);

  const { data: rows, error } = await sb.from('wf_staff_text_queue')
    .select('id, location_id, staff_id, mobile, message, kind, topic, shift_id, request_id, shift_start_at, ref, created_at')
    .eq('status', 'waiting').order('created_at', { ascending: true }).order('id', { ascending: true }).limit(MAX_ROWS);
  if (error) return json({ error: `could not read the waiting list: ${error.message}` }, 500);
  if (!rows?.length) return json({ ok: true, people: 0, texted: 0, pushed: 0, dropped: 0, failed: 0 });

  const locIds = [...new Set(rows.map((r: any) => r.location_id))];
  const { data: locs } = await sb.from('locations').select('id, name, timezone, currency').in('id', locIds);
  const loc = new Map((locs ?? []).map((l: any) => [l.id, l]));

  // Each person at each site, and whether it is time.
  const byPerson = new Map<string, any[]>();
  for (const r of rows as any[]) {
    const k = `${r.location_id}|${r.staff_id}`;
    if (!byPerson.has(k)) byPerson.set(k, []);
    byPerson.get(k)!.push(r);
  }
  const now = Date.now();
  const due = [...byPerson.values()].filter((list) => personDue(list, loc.get(list[0].location_id)?.timezone || 'Europe/London', now)).slice(0, MAX_PEOPLE);
  if (!due.length) return json({ ok: true, people: 0, texted: 0, pushed: 0, dropped: 0, failed: 0 });

  // What the "still worth sending" check reads: the open shifts and open requests named, who has asked
  // for those shifts since, and each person as they are now (status, mobile).
  const dueRows = due.flat();
  const shiftIds = [...new Set(dueRows.filter((r) => r.kind === 'open' && r.shift_id).map((r) => r.shift_id))];
  const requestIds = [...new Set(dueRows.filter((r) => r.kind === 'open' && r.request_id).map((r) => r.request_id))];
  const staffIds = [...new Set(dueRows.map((r) => r.staff_id))];
  const [{ data: shifts, error: sErr }, { data: reqs, error: qErr }, { data: asks, error: aErr }, { data: staffRows, error: pErr }] = await Promise.all([
    shiftIds.length ? sb.from('wf_shifts').select('id, staff_id, status').in('id', shiftIds) : Promise.resolve({ data: [], error: null }),
    requestIds.length ? sb.from('wf_swap_requests').select('id, status').in('id', requestIds) : Promise.resolve({ data: [], error: null }),
    shiftIds.length ? sb.from('wf_swap_requests').select('shift_id, to_staff_id').in('shift_id', shiftIds).eq('kind', 'claim').in('status', ['pending', 'approved']) : Promise.resolve({ data: [], error: null }),
    sb.from('wf_staff').select('id, status, mobile').in('id', staffIds),
  ]);
  // A failed read keeps the line (undefined below), never drops it.
  const shiftOf = new Map((shifts ?? []).map((s: any) => [s.id, s]));
  const reqOf = new Map((reqs ?? []).map((q: any) => [q.id, q]));
  const asked = new Set((asks ?? []).map((a: any) => `${a.shift_id}|${a.to_staff_id}`));
  const personOf = new Map((staffRows ?? []).map((p: any) => [p.id, p]));

  let texted = 0, pushed = 0, dropped = 0, failed = 0;
  const onePerson = async (list: any[]) => {
    const taken = await claim(list.map((r) => Number(r.id)));
    const mine = list.filter((r) => taken.has(Number(r.id)));
    if (!mine.length) return;
    const l = loc.get(mine[0].location_id);
    const staffId = mine[0].staff_id;
    const person = pErr ? undefined : (personOf.get(staffId) ?? null);
    // A leaver, someone on hold, or a record gone: nothing is sent.
    if (person === null || (person && (person.status === 'leaver' || person.status === 'onHold'))) {
      await finish(mine.map((r) => r.id), 'dropped'); dropped += mine.length; return;
    }
    const kept = newestPerTopic(mine);
    const older = mine.filter((r) => !kept.includes(r)).map((r) => r.id);
    const worth = kept.filter((r) => stillWorthSending(r, {
      now,
      shift: r.shift_id && r.kind === 'open' && !sErr ? (shiftOf.get(r.shift_id) ?? null) : undefined,
      request: r.request_id && r.kind === 'open' && !qErr ? (reqOf.get(r.request_id) ?? null) : undefined,
      asked: r.shift_id && r.kind === 'open' && !aErr ? asked.has(`${r.shift_id}|${staffId}`) : false,
    }));
    const stale = kept.filter((r) => !worth.includes(r)).map((r) => r.id);
    await finish([...older, ...stale], 'dropped');
    dropped += older.length + stale.length;
    if (!worth.length) return;
    const text = digestText(l?.name || '', worth);
    const ids = worth.map((r) => r.id);
    // The app first: they may have it now.
    const reached = await Promise.race([
      pushStaff([staffId], { title: l?.name || 'ServOS', body: text, data: { type: 'rota_notification', kind: 'digest' } }).catch(() => new Set<string>()),
      new Promise<Set<string>>((r) => setTimeout(() => r(new Set()), PUSH_CAP_MS)),
    ]);
    if (reached.has(staffId)) { await finish(ids, 'pushed'); pushed++; return; }
    // Their number as it is now (read the site's way). A number taken off their record is not texted;
    // the saved one is used only when the record could not be read.
    const to = person ? (person.mobile ? toE164(person.mobile, { currency: l?.currency || 'GBP' }) : null) : worth[worth.length - 1].mobile;
    if (!to) { await finish(ids, 'dropped'); dropped += ids.length; return; }
    const ok = await sendText(to, text, mine[0].location_id, worth[worth.length - 1].ref || null);
    await finish(ids, ok ? 'sent' : 'failed');
    if (ok) texted++; else failed++;
  };
  for (let i = 0; i < due.length; i += AT_ONCE) await Promise.all(due.slice(i, i + AT_ONCE).map((list) => onePerson(list).catch((e) => { console.error('[staff-texts-digest]', (e as Error)?.message); failed++; })));
  return json({ ok: true, people: due.length, texted, pushed, dropped, failed });
});
