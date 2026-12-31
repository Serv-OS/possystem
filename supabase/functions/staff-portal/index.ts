// supabase/functions/staff-portal/index.ts
// MARKER 5.11.101 staff-portal open shifts and swaps
// MARKER 5.11.102 staff-portal push beside the texts (through _shared/staffNotify.ts)
// MARKER 5.12.89 staff-portal request_document reinstate doc_submit postcode
//
// The staff self-service app (?mode=staff) — server side. Staff see their own
// shifts, announcements, timesheets and details from their own phone, so the
// shared clock-in tablet is never held hostage by a 20-minute training module.
//
// AUTH MODEL (Peter, 6 Aug): onboarding emails the new starter a link; the link
// lets them CREATE THEIR USER AND PASSWORD (Supabase Auth on the Ops project);
// after that they log in with email + password from the app itself.
//
//   invite        { staff_id }                 BO-authenticated. Stamps a one-use
//                                              7-day token on wf_staff and emails
//                                              the create-your-login link.
//   accept_invite { token, password }          Public. Verifies the token, creates
//                                              (or re-passwords) the auth user,
//                                              links wf_staff.portal_user_id.
//   reset_start   { email }                    Public. If the email matches a staff
//                                              record, sends a fresh link. Always
//                                              answers ok — no account enumeration.
//   snapshot      (Bearer = staff JWT)         Their profile, next shifts (14d),
//                                              announcements, timesheets (28d).
//   shift_claim / shift_drop / swap_cancel / swap_decline / availability_set   (Bearer)
//                                              v5.11.101 open shifts and swaps (openShifts.ts):
//                                              every change judged by the database.
//   request_document { doc_id | staff_id+type, verdict?, note? }   BO-authenticated (5.12.89). Asks the person
//                                              for a document again (rejected, expired or just Resend): stamps
//                                              the row, emails them with the reason, shows in their Tasks.
//   reinstate     { staff_id }                 BO-authenticated (5.12.89). A leaver comes back: the same record,
//                                              with its documents, timesheets and holiday ledger.
//   doc_upload_url / doc_submit (Bearer)       5.12.89: the person uploads a document they were asked for again.
//   update_details{ patch } (Bearer)           Address / emergency contact / bank / date of birth / ID number (5.12.85).
//                                              Bank changes are audited AND pinged
//                                              to the venue activity feed — a bank
//                                              swap is the classic payroll fraud.
//
// TRUST: service_role client, self-fenced (the workforce-clock model). A portal
// auth user has no user_locations row and only the EMPTY user_profiles row the
// database makes for every login (no company, no site), so every BO RLS policy
// treats them as nobody; the ONLY door to data is this function.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { isBackOfficeLogin, NO_ACCESS_PROFILE } from '../_shared/boPrincipal.js';
import { openOnboardingSteps } from '../_shared/onboardingOpen.js';
// v5.11.101: open shifts, swaps, availability and the venue's region pack (openShifts.ts).
import { venueFacts, regionForApp, swapsSnapshot, handleSwapAction } from './openShifts.ts';
import { regionPack } from '../_shared/regionPack.js';
import { dayText } from '../_shared/venueDates.js';
import { linkedShiftsFor } from '../_shared/linkedShifts.js';
import { asksCashTips } from '../_shared/cashTips.js';
import { textBox, saveTextChoice } from './textConsent.ts';
import { pickClockTarget } from '../_shared/shiftClockTarget.js';
import { primaryRecord } from '../_shared/primaryLocation.js';
import { isHeadOffice, HEAD_OFFICE_CLOCK_WORDS } from '../_shared/headOffice.js';
// 5.12.61: blocked periods for time off (no holiday requests over Christmas). The staff app reads
// them in the snapshot and a request inside one is refused in words.
import { blockFor, blockWords, upcomingBlocks } from '../_shared/leaveBlocks.js';
// 5.12.85: the person's own date of birth and ID number (NI number or SSN last 4), one copy with the app.
import { niProblem, ssnLast4Problem, dobProblem, normaliseNi, idNumberKind, idDetailsStep, ID_WORDS } from '../_shared/staffIdRules.js';
// 5.12.89 (HR feedback, 23 Nov 2026): documents asked for again, with the manager's reason; a changed
// UK address needs its postcode. One copy each with the app.
import { docRequestsFor, requestReason, requestWords, requestEmail, rejectNoteProblem, cleanNote, docFileName } from '../_shared/docRequests.js';
import { addressChangeProblem } from '../_shared/staffAddress.js';
import { docLabel } from '../_shared/regionPack.js';
import { fenceReason } from '../_shared/venueDistance.js';
import { trainingPathFor } from '../_shared/docPaths.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
// Staff-facing links (invite email, contract sign, 'open my app') must point at
// the real staff domain, NOT the Vercel deploy URL. Set as the PUBLIC_APP_BASE
// secret; the fallback matches it so a missing secret can't email a dead link.
const APP_BASE = (Deno.env.get('PUBLIC_APP_BASE') ?? 'https://dev.serv-os.app').replace(/\/+$/, '');
const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map(b => b.toString(16).padStart(2, '0')).join('');
}
const newToken = () => {
  const b = new Uint8Array(32); crypto.getRandomValues(b);
  return Array.from(b).map(x => x.toString(16).padStart(2, '0')).join('');
};

/** The staff record behind a portal JWT, or null. Leavers lose access. */
async function staffFromJwt(req: Request) {
  const auth = req.headers.get('authorization') || '';
  const jwt = auth.replace(/^Bearer\s+/i, '');
  if (!jwt) return null;
  const { data, error } = await admin.auth.getUser(jwt);
  if (error || !data?.user) return null;
  const { data: rows } = await admin.from('wf_staff')
    .select('*').eq('portal_user_id', data.user.id).neq('status', 'leaver').limit(1);
  return rows?.[0] ?? null;
}


// ── GEOFENCED CLOCK-IN ───────────────────────────────────────────────────────
// The staff app sends a location reading; THIS FILE decides. The phone is never
// the judge, so a tampered app cannot approve itself — the worst it can do is
// send a lie, and a lie about being 4km away still refuses.
//
// HARD BLOCK (Peter, 31 Aug 2026): outside the radius, clocking IN is refused.
// Clocking OUT, breaks and ending breaks are NEVER refused: ending paid time
// lowers the bill so there is no fraud to defend against, and trapping someone
// off-site with an open shift only corrupts the pay record.
//
// When a phone genuinely cannot get a fix the answer is an in-venue device, not
// an exception here. There is deliberately no "no reading, allow anyway" path.

/** Metres between two lat/lng points (haversine). */
function metresBetween(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

type Verdict = { verdict: string; distance_m: number | null; accuracy_m: number | null; allowed: boolean; reason?: string };

/** Judge one clock-in against the venue fence. */
async function judgeFence(locationId: string, fix: Record<string, unknown> | null): Promise<Verdict> {
  const { data: vs } = await admin.from('wf_venue_settings')
    .select('clock_geofence').eq('location_id', locationId).maybeSingle();
  const g = (vs?.clock_geofence ?? {}) as Record<string, unknown>;

  // Fence off, or never pinned: phone clocking is not being policed here.
  if (!g.enabled || typeof g.lat !== 'number' || typeof g.lng !== 'number') {
    return { verdict: 'not_enforced', distance_m: null, accuracy_m: null, allowed: true };
  }

  const radius = Number(g.radius_m) || 150;
  const ceiling = Number(g.accuracy_ceiling_m) || 100;

  if (!fix || typeof fix.lat !== 'number' || typeof fix.lng !== 'number') {
    return { verdict: 'no_fix', distance_m: null, accuracy_m: null, allowed: false,
             reason: 'We could not check your location. Please clock in on a device at the venue.' };
  }
  // Android reports a fake-location app. iOS cannot, and we say so publicly
  // rather than implying a guarantee we do not have.
  if (fix.mocked === true) {
    return { verdict: 'mocked', distance_m: null, accuracy_m: null, allowed: false,
             reason: 'Your phone is reporting a simulated location. Please clock in on a device at the venue.' };
  }
  const accuracy = typeof fix.accuracy === 'number' ? Math.round(fix.accuracy) : null;
  // A reading too vague to place someone is treated as NO reading, so inflating
  // the accuracy number costs the same as switching location off. It is not a
  // free pass through the fence.
  if (accuracy != null && accuracy > ceiling) {
    return { verdict: 'no_fix', distance_m: null, accuracy_m: accuracy, allowed: false,
             reason: 'Your location is not accurate enough right now. Please clock in on a device at the venue.' };
  }
  // A stale cached fix could place someone where they were an hour ago.
  const ageMs = typeof fix.age_ms === 'number' ? fix.age_ms : 0;
  if (ageMs > 120000) {
    return { verdict: 'no_fix', distance_m: null, accuracy_m: accuracy, allowed: false,
             reason: 'Your location reading is out of date. Please try again.' };
  }

  const d = metresBetween(fix.lat as number, fix.lng as number, g.lat as number, g.lng as number);
  // Give the benefit of the reading's own error margin, so someone genuinely at
  // the door is not refused by ordinary GPS drift.
  const effective = accuracy != null ? Math.max(0, d - accuracy) : d;
  if (effective <= radius) {
    return { verdict: 'inside', distance_m: d, accuracy_m: accuracy, allowed: true };
  }
  return { verdict: 'outside', distance_m: d, accuracy_m: accuracy, allowed: false,
           reason: `You are about ${d < 1000 ? d + 'm' : (d / 1000).toFixed(1) + 'km'} from the venue. You can clock in once you arrive.` };
}

/** Durable evidence. Distance only — never coordinates. Never throws. */

// 5.12.54: a person linked at several sites (wf_staff.person_id) clocks in at the site of the shift they
// are on, not the site their login belongs to (_shared/shiftClockTarget.js). This gathers their live
// records, those sites' names, zones and clock settings, their open sheet anywhere, and their published
// shifts around today. A person at one site gets just their own record, as before.
async function clockContext(staff: any) {
  let recs: any[] = [{ id: staff.id, location_id: staff.location_id, head_office: staff.head_office === true }];
  if (staff.person_id && staff.org_id) {
    // select('*'): head_office arrives with 20261119a and reads as not ticked before it has run.
    const { data } = await admin.from('wf_staff').select('*')
      .eq('org_id', staff.org_id).eq('person_id', staff.person_id).neq('status', 'leaver');
    const others = (data ?? []).filter((r: any) => r.id !== staff.id);
    recs = [...recs, ...others.map((r: any) => ({ id: r.id, location_id: r.location_id, head_office: r.head_office === true }))];
  }
  const locIds = [...new Set(recs.map((r) => r.location_id))];
  const ids = recs.map((r) => r.id);
  const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
  const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
  const [{ data: locs }, { data: vss }, { data: open }, { data: shifts }] = await Promise.all([
    admin.from('locations').select('id, name, timezone').in('id', locIds),
    admin.from('wf_venue_settings').select('location_id, settings, clock_geofence').in('location_id', locIds),
    admin.from('wf_timesheets').select('id, staff_id, location_id, clock_in, break_open_at, break_taken').in('staff_id', ids).is('clock_out', null)
      .order('clock_in', { ascending: false }).limit(5),
    admin.from('wf_shifts').select('id, staff_id, location_id, shift_date, start_time, finish_time').in('staff_id', ids)
      .eq('status', 'published').gte('shift_date', yesterday).lte('shift_date', tomorrow).limit(50),
  ]);
  const locOf = Object.fromEntries((locs ?? []).map((l: any) => [l.id, l]));
  const vsOf = Object.fromEntries((vss ?? []).map((v: any) => [v.location_id, v]));
  const records = recs.map((r) => ({ id: r.id, location_id: r.location_id, site: locOf[r.location_id]?.name || 'your site',
    tz: locOf[r.location_id]?.timezone || 'Europe/London', /* batch 8 ok: which shift a clock in lands on, for a venue row with no zone; no time is shown from it */ noShift: vsOf[r.location_id]?.settings?.clockInNoShift === 'refuse' ? 'refuse' : 'ask',
    // 5.12.56: a head office record (ticked, and Head office staff on at that site) never clocks in.
    headOffice: isHeadOffice(r, vsOf[r.location_id]?.settings ?? null) }));
  // Clock in only ever lands on a record that is not head office; all head office = no clock in at all.
  const clockRecords = records.filter((r) => !r.headOffice);
  return { records, clockRecords, open: open ?? [], shifts: shifts ?? [], vsOf };
}

async function recordClockEvent(row: Record<string, unknown>) {
  try { await admin.from('wf_clock_events').insert(row); }
  catch (e) { console.error('[staff-portal] clock event not recorded:', (e as Error).message); }
}

/** 5.12.354: why a leaver left, from the archive request: { leaver_type, leaver_reason } (trimmed, 120 at most). */
function leaverWhy(body: any): Record<string, string> {
  const clean = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, 120);
  const out: Record<string, string> = {};
  const t = clean(body?.leaver_type), r = clean(body?.leaver_reason);
  if (t) out.leaver_type = t;
  if (r) out.leaver_reason = r;
  return out;
}
const missingLeaverCols = (e: unknown) => /leaver_(type|reason)|42703|PGRST204/i.test(`${(e as any)?.code || ''} ${(e as any)?.message || e || ''}`);

/** Is the calling BO user allowed to manage this staff member's location? */
async function callerManagesLocation(req: Request, locationId: string): Promise<{ ok: boolean; name?: string; id?: string }> {
  const auth = req.headers.get('authorization') || '';
  const jwt = auth.replace(/^Bearer\s+/i, '');
  if (!jwt) return { ok: false };
  const { data, error } = await admin.auth.getUser(jwt);
  if (error || !data?.user) return { ok: false };
  const uid = data.user.id;
  const { data: ul } = await admin.from('user_locations').select('location_id, role').eq('user_id', uid).eq('location_id', locationId).limit(1);
  if (!ul?.length) return { ok: false };
  // Inviting mints a credential — membership alone is not enough.
  const role = String(ul[0].role || '').toLowerCase();
  if (!['owner', 'admin', 'manager'].includes(role)) return { ok: false };
  // 5.12.89: the column is full_name. It was read as display_name, which does not exist, so the read
  // failed and every audit line said "Manager".
  const { data: prof } = await admin.from('user_profiles').select('full_name, email').eq('id', uid).maybeSingle();
  return { ok: true, id: uid, name: prof?.full_name || prof?.email || 'Manager' };
}

/** 5.12.89: an owner, admin or manager of the venue, or the ServOS super admin (support acting for
 *  a venue it has no site row at). For the two 5.12.89 Back Office actions; invite and offboard keep
 *  the stricter rule above. */
async function callerManagesOrSuper(req: Request, locationId: string): Promise<{ ok: boolean; name?: string; id?: string }> {
  const c = await callerManagesLocation(req, locationId);
  if (c.ok) return c;
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt) return { ok: false };
  const { data, error } = await admin.auth.getUser(jwt);
  if (error || !data?.user || (data.user as any).is_anonymous) return { ok: false };
  const { data: prof } = await admin.from('user_profiles').select('role, full_name, email').eq('id', data.user.id).maybeSingle();
  if (prof?.role !== 'super_admin') return { ok: false };
  return { ok: true, id: data.user.id, name: prof.full_name || prof.email || 'ServOS support' };
}

async function sendInviteEmail(staff: any, token: string, resend: boolean) {
  const url = `${APP_BASE}/?mode=staff&invite=${token}`;
  const first = String(staff.name || 'there').split(' ')[0];
  const html = `<div style="font-family:system-ui,sans-serif;max-width:560px">
    <p>Hi ${first},</p>
    <p>${resend ? 'Here is a fresh link to' : 'Welcome! As part of your onboarding you can now'} set up your <strong>ServOS staff app</strong> login.
    You'll use it to see your shifts, announcements, timesheets and training, and to keep your details up to date.</p>
    <p style="margin:22px 0"><a href="${url}" style="background:#15C26A;color:#fff;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:700">Create my login</a></p>
    <p style="color:#667">The link works once and expires in 7 days. If it has expired, ask your manager to send a new one.</p>
  </div>`;
  const res = await fetch(`${SUPABASE_URL}/functions/v1/send-receipt`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${SERVICE_ROLE}` },
    body: JSON.stringify({ location_id: staff.location_id, to: staff.email, subject: 'Set up your ServOS staff app login', html, text: `Hi ${first}, set up your ServOS staff app login: ${url} (link works once, expires in 7 days)` }),
  });
  if (!res.ok) throw new Error(`invite email failed (${res.status})`);
}

/** Stamp a fresh single-use invite token on the staff row + email it. */
async function issueInvite(staff: any, resend: boolean) {
  if (!staff.email) throw new Error('This staff member has no email address on file');
  const token = newToken();
  const { error } = await admin.from('wf_staff').update({
    portal_invite_hash: await sha256(token),
    portal_invite_expires: new Date(Date.now() + 7 * 86400000).toISOString(),
  }).eq('id', staff.id);
  if (error) throw new Error(error.message);
  await sendInviteEmail(staff, token, resend);
}

async function audit(staff: any, action: string, before: unknown, after: unknown) {
  // Best-effort append to the tamper-evident log; chain hash comes from the
  // previous row like the other writers.
  try {
    // Chain by LOCATION ordered by `at` — matching workforce-compute, the other
    // writer. (This read used to order by a non-existent `created_at`, so it
    // 400'd, prev_hash was always null and the chain was decorative.) The
    // hashed timestamp is the one we persist, so row_hash is recomputable.
    const { data: prev, error: prevErr } = await admin.from('wf_audit').select('row_hash')
      .eq('location_id', staff.location_id).order('at', { ascending: false }).limit(1);
    if (prevErr) throw new Error(`audit chain read failed: ${prevErr.message}`);
    const prevHash = prev?.[0]?.row_hash ?? null;
    const at = new Date().toISOString();
    const rowHash = await sha256(JSON.stringify({ prevHash, action, staff: staff.id, after, at }));
    await admin.from('wf_audit').insert({
      location_id: staff.location_id, org_id: staff.org_id,
      actor_id: null, actor_name: `${staff.name} (staff app)`,
      action, entity: 'wf_staff', entity_id: String(staff.id),
      before, after, prev_hash: prevHash, row_hash: rowHash, at,
    });
  } catch (e) { console.error('[staff-portal] audit failed:', (e as Error).message); }
}


// How many onboarding steps are genuinely open, derived from EVIDENCE — the
// stored steps array goes stale (it predates POS access / bank details landing
// via other paths). An explicitly-complete stored step still counts as done.
// v5.11.101: one copy of the onboarding rule (_shared/onboardingOpen.js), the open shift rule's too.

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const body = await req.json().catch(() => ({}));
    const action = body.action || 'snapshot';

    // ── invite: BO-side. Manager sends (or re-sends) the create-login email ──
    // SECOND SIGN IN STEP (docs/SECOND_STEP.md): invite, notify_training and offboard are
    // Back Office actions, so a password only Back Office login is refused once enforcement
    // is on. The staff app's own actions below (snapshot, clock, details) are deliberately
    // NOT checked: staff app logins reach only that person's own records, through this
    // function, and are out of scope for the Back Office second step.
    //
    // CHECKED (fix round, 20 Sep 2026): the money actions, for a caller that ALSO has Back
    // Office reach. An owner who is a linked staff member has ONE account: a thief with that
    // password, at aal1, could change the payroll bank account here while enforcement was on
    // everywhere else. A staff only login is untouched: this is its own door.
    if (action === 'update_details' || action === 'accept_invite_bank') {
      const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
      const { data: who } = jwt ? await admin.auth.getUser(jwt) : { data: null } as any;
      const callerId = (who as any)?.user?.id ? String((who as any).user.id) : '';
      if (callerId) {
        const [{ data: ul }, { data: prof }] = await Promise.all([
          admin.from('user_locations').select('location_id').eq('user_id', callerId).limit(1),
          admin.from('user_profiles').select('role, location_id').eq('id', callerId).maybeSingle(),
        ]);
        const hasBackOfficeReach = (ul ?? []).length > 0
          || String((prof as any)?.role ?? '') === 'super_admin'
          || !!(prof as any)?.location_id;
        if (hasBackOfficeReach) {
          const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock;
        }
      }
    }

    if (action === 'invite') {
      const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock;
      const { data: staff } = await admin.from('wf_staff').select('*').eq('id', body.staff_id).maybeSingle();
      if (!staff) return json({ error: 'staff member not found' }, 404);
      const caller = await callerManagesLocation(req, staff.location_id);
      if (!caller.ok) return json({ error: 'not allowed' }, 403);
      await issueInvite(staff, !!staff.portal_user_id || !!staff.portal_invite_hash);
      return json({ ok: true, sentTo: staff.email });
    }

    // ── notify_training: tell someone they have training to do. BO-authorised,
    //    called straight after an assignment. Email + it shows in their app. ──
    if (action === 'notify_training') {
      const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock;
      const { data: staffRow } = await admin.from('wf_staff').select('*').eq('id', body.staff_id).maybeSingle();
      if (!staffRow) return json({ error: 'staff member not found' }, 404);
      const caller = await callerManagesLocation(req, staffRow.location_id);
      if (!caller.ok) return json({ error: 'not allowed' }, 403);
      if (!staffRow.email) return json({ ok: true, skipped: 'no-email' });
      const first = String(staffRow.name || 'there').split(' ')[0];
      // 5.12.57: the due date the venue's way ("3 November" UK as before, "November 3" US)
      const { data: dueLoc } = body.due ? await admin.from('locations').select('currency').eq('id', staffRow.location_id).maybeSingle() : { data: null };
      const due = body.due ? (dayText(String(body.due).slice(0, 10), { venue: dueLoc?.currency || 'GBP', month: 'long', year: false }) || null) : null;
      const url = `${APP_BASE}/?mode=staff`;
      const html = `<div style="font-family:system-ui,sans-serif;max-width:560px">
        <p>Hi ${first},</p>
        <p>You have new training to complete: <strong>${String(body.module_name || 'a training module')}</strong>${due ? `, due by <strong>${due}</strong>` : ''}.</p>
        <p>Open the staff app, read through it, and confirm when you're done.</p>
        <p style="margin:22px 0"><a href="${url}" style="background:#15C26A;color:#fff;padding:12px 22px;border-radius:10px;text-decoration:none;font-weight:700">Open my staff app</a></p>
      </div>`;
      const res = await fetch(`${SUPABASE_URL}/functions/v1/send-receipt`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${SERVICE_ROLE}` },
        body: JSON.stringify({ location_id: staffRow.location_id, to: staffRow.email, subject: `Training to complete: ${body.module_name || 'new module'}`, html, text: `Hi ${first}, you have training to complete: ${body.module_name}${due ? ` (due ${due})` : ''}. Open your staff app: ${url}` }),
      });
      if (!res.ok) return json({ error: `Email failed (${res.status})` }, 502);
      return json({ ok: true, sentTo: staffRow.email });
    }

    // ── outstanding: what this person still owes, by PIN. Used by the Time
    //    Clock so clocking in/out flags it on the shared tablet — no login,
    //    no personal data beyond counts and titles. ────────────────────────────
    if (action === 'outstanding') {
      const { location_id, staff_id } = body;
      if (!location_id || !staff_id) return json({ error: 'missing location_id / staff_id' }, 400);
      const today = new Date().toISOString().slice(0, 10);
      const [{ data: tr }, { data: onbRows }] = await Promise.all([
        admin.from('wf_training_assignments')
          .select('due_date, status, wf_training_modules(name)')
          .eq('staff_id', staff_id).eq('location_id', location_id).neq('status', 'complete'),
        admin.from('wf_onboarding').select('steps, meta').eq('staff_id', staff_id)
          .order('created_at', { ascending: false }).limit(1),
      ]);
      const training = (tr ?? []).map((a: any) => ({ name: a.wf_training_modules?.name || 'Training', due: a.due_date, overdue: !!(a.due_date && a.due_date < today) }));
      const { data: stRow } = await admin.from('wf_staff').select('pos_user_id, bank_account_masked').eq('id', staff_id).maybeSingle();
      const onbOpen = openOnboardingSteps(onbRows?.[0], stRow, regionPack({ currency: (await venueFacts(admin, location_id)).currency }).bankDetails);
      return json({ ok: true, training, onboardingOpen: onbOpen, total: training.length + onbOpen });
    }

    // ── offboard: mark a leaver AND revoke every kind of access, atomically.
    //    Before v5.6.10 archiving only flipped wf_staff.status — the person's
    //    till PIN and Back Office login kept working until someone remembered
    //    two separate manual toggles. BO access is revoked PER VENUE (people
    //    work at more than one); the login itself is only disabled when no
    //    venue remains. Super-admin accounts are never touched. ──────────────
    if (action === 'offboard') {
      const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock;
      const { data: staffRow } = await admin.from('wf_staff').select('*').eq('id', body.staff_id).maybeSingle();
      if (!staffRow) return json({ error: 'staff member not found' }, 404);
      const caller = await callerManagesLocation(req, staffRow.location_id);
      if (!caller.ok) return json({ error: 'Only an owner or manager of this venue can offboard staff' }, 403);

      const done: Record<string, unknown> = { posDeactivated: false, boVenueRevoked: false, boLoginDisabled: false };

      // 1. The HR record: leaver + date (idempotent).
      // 5.12.354: + why they left (type and reason, as the manager picked them). Before 20270214a has run
      // the two columns are missing: the leaver is archived as before, without them.
      const today = new Date().toISOString().slice(0, 10);
      const why = leaverWhy(body);
      const base = { status: 'leaver', leaver_date: staffRow.leaver_date || today };
      let { error: hrErr } = await admin.from('wf_staff').update({ ...base, ...why }).eq('id', staffRow.id);
      if (hrErr && Object.keys(why).length && missingLeaverCols(hrErr)) ({ error: hrErr } = await admin.from('wf_staff').update(base).eq('id', staffRow.id));
      if (hrErr) return json({ error: hrErr.message }, 500);

      // 2. The till: deactivate their POS user so the PIN stops working.
      let authUserId: string | null = null;
      if (staffRow.pos_user_id) {
        const { data: member } = await admin.from('staff_members')
          .select('id, auth_user_id, active').eq('id', staffRow.pos_user_id).maybeSingle();
        if (member) {
          authUserId = member.auth_user_id || null;
          const { error } = await admin.from('staff_members').update({ active: false }).eq('id', member.id);
          done.posDeactivated = !error;
        }
      }

      // 3. Back Office: drop THIS venue's access row; disable the login only
      //    when that was their last venue. Never a super_admin's account.
      if (authUserId) {
        const { data: prof } = await admin.from('user_profiles').select('role').eq('id', authUserId).maybeSingle();
        if (prof?.role !== 'super_admin') {
          const { error: delErr } = await admin.from('user_locations')
            .delete().eq('user_id', authUserId).eq('location_id', staffRow.location_id);
          done.boVenueRevoked = !delErr;
          const { data: remaining } = await admin.from('user_locations')
            .select('location_id').eq('user_id', authUserId).limit(1);
          if (!remaining?.length) {
            const { error: boErr } = await admin.from('user_profiles').update({ bo_access: false }).eq('id', authUserId);
            done.boLoginDisabled = !boErr;
          }
        }
      }

      // 4. The staff app locks leavers out by itself (staffFromJwt refuses
      //    status='leaver'), and any pending invite dies with the status too —
      //    but clear the invite token so a live emailed link is dead tonight.
      await admin.from('wf_staff').update({ portal_invite_hash: null, portal_invite_expires: null }).eq('id', staffRow.id);

      await audit(staffRow, 'staff.offboarded', { status: staffRow.status }, { by: caller.name, ...done });
      return json({ ok: true, ...done });
    }

    // ── request_document (5.12.89): ask a team member for a document again. BO-authorised.
    //    HR feedback, 23 Nov 2026: a rejected Right to Work upload could not be asked for again and
    //    the person was never told why. One door for the three cases:
    //      verdict 'reject'  the review just refused it: the reason is required and kept on the row
    //      a held document   Resend: stamps requested_at so the staff app asks again
    //      staff_id + type   a required document that was never sent: makes the empty row and asks
    //    The row is written here (not from the browser) so the stamp, the email and the audit line
    //    are one action. Before 20261205a has run the three new columns do not exist: the write is
    //    retried without them, and the reason still reaches the person in the email. ──
    if (action === 'request_document') {
      const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock;
      const reject = body.verdict === 'reject';
      const note = cleanNote(body.note);
      if (reject) { const bad = rejectNoteProblem(note); if (bad) return json({ error: bad }, 400); }
      let doc: any = null;
      if (body.doc_id) {
        const { data } = await admin.from('wf_documents').select('*').eq('id', String(body.doc_id)).maybeSingle();
        doc = data;
        if (!doc) return json({ error: 'document not found' }, 404);
      }
      // 5.12.350: a signed copy is the record of what they signed; it is never asked for again or replaced.
      if (/^signed(Offer|Contract)$/.test(String(doc ? doc.type : body.type || ''))) return json({ error: 'A signed copy is kept by ServOS and cannot be asked for again' }, 400);
      const staffId = doc ? doc.staff_id : String(body.staff_id || '');
      const { data: staffRow } = await admin.from('wf_staff').select('*').eq('id', staffId).maybeSingle();
      if (!staffRow) return json({ error: 'staff member not found' }, 404);
      const locationId = doc ? doc.location_id : staffRow.location_id;
      const caller = await callerManagesOrSuper(req, locationId);
      if (!caller.ok) return json({ error: 'Only an owner or manager of this venue can ask for documents' }, 403);
      if (staffRow.status === 'leaver') return json({ error: 'They have left. Reinstate them first.' }, 400);
      const venue = await venueFacts(admin, locationId);
      const nowIso = new Date().toISOString();
      const missingCols = (e: any) => /review_note|requested_at|requested_by|42703|PGRST204/i.test(`${e?.code || ''} ${e?.message || ''}`);
      let kept = true;   // did the reason and the stamp reach the row (20261205a run)?
      if (!doc) {
        const type = String(body.type || '').replace(/[^a-z0-9]/gi, '').slice(0, 40);
        if (!type) return json({ error: 'document type required' }, 400);
        const { data: held } = await admin.from('wf_documents').select('*').eq('staff_id', staffRow.id).eq('type', type).eq('location_id', locationId)
          .order('created_at', { ascending: false }).limit(1);
        doc = held?.[0] ?? null;
        if (!doc) {
          const base = { location_id: locationId, org_id: staffRow.org_id, staff_id: staffRow.id, type, status: 'missing' };
          let ins = await admin.from('wf_documents').insert({ ...base, requested_at: nowIso, requested_by: caller.id, review_note: note || null }).select().single();
          if (ins.error && missingCols(ins.error)) { kept = false; ins = await admin.from('wf_documents').insert(base).select().single(); }
          if (ins.error) return json({ error: ins.error.message }, 500);
          doc = ins.data;
        }
      }
      if (doc.status === 'pending' && !reject) return json({ error: 'They have already sent this one. Review it first.' }, 400);
      const before = { status: doc.status, review_note: doc.review_note ?? null, requested_at: doc.requested_at ?? null };
      const base: Record<string, unknown> = reject
        ? { status: 'rejected', verified_by: caller.id, verified_at: nowIso, updated_at: nowIso }
        : { updated_at: nowIso };
      const extra: Record<string, unknown> = { requested_at: nowIso, requested_by: caller.id, ...(reject || note ? { review_note: note || null } : {}) };
      let up = await admin.from('wf_documents').update({ ...base, ...extra }).eq('id', doc.id).select().single();
      if (up.error && missingCols(up.error)) { kept = false; up = await admin.from('wf_documents').update(base).eq('id', doc.id).select().single(); }
      if (up.error) return json({ error: up.error.message }, 500);
      doc = up.data;
      const reason = reject ? 'rejected' : (requestReason(doc, venue.todayIso) || (doc.file_url ? 'requested' : 'missing'));
      const label = docLabel(doc.type);
      // Tell them. No email on file is not an error: the staff app still asks, and the answer says so.
      let emailed = false;
      if (staffRow.email) {
        try {
          const mail = requestEmail({ first: String(staffRow.name || 'there').split(' ')[0], label, reason, note: note || doc.review_note || '', url: `${APP_BASE}/?mode=staff`, venueName: venue.name });
          const res = await fetch(`${SUPABASE_URL}/functions/v1/send-receipt`, {
            method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${SERVICE_ROLE}` },
            body: JSON.stringify({ location_id: locationId, to: staffRow.email, subject: mail.subject, html: mail.html, text: mail.text }),
          });
          emailed = res.ok;
          if (!res.ok) console.error(`[staff-portal] request_document email: ${res.status}`);
        } catch (e) { console.error('[staff-portal] request_document email:', (e as Error).message); }
      }
      await audit(staffRow, reject ? 'document.rejected' : 'document.requested', before, { by: caller.name, doc_id: doc.id, type: doc.type, reason, note: note || null, emailed });
      return json({ ok: true, doc, reason, emailed, sentTo: emailed ? staffRow.email : null, hasLogin: !!staffRow.portal_user_id, kept });
    }

    // ── reinstate (5.12.89): a leaver comes back. BO-authorised, the mirror of offboard.
    //    Peter, 23 Nov 2026: "we need a way to reinstate someone and if they are already on that
    //    company/locations system, it needs to say so and do a reinstatement". The SAME record comes
    //    back, so their documents, timesheets, onboarding and holiday ledger are theirs again.
    //      the HR record   active, leaver date cleared
    //      the staff app   works again by itself (it only refuses leavers)
    //      the till        their own till user is switched back on, unless somebody now uses that PIN
    //      Back Office     NOT given back: offboarding removed it and it is granted on the Team page
    if (action === 'reinstate') {
      const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock;
      const { data: staffRow } = await admin.from('wf_staff').select('*').eq('id', body.staff_id).maybeSingle();
      if (!staffRow) return json({ error: 'staff member not found' }, 404);
      const caller = await callerManagesOrSuper(req, staffRow.location_id);
      if (!caller.ok) return json({ error: 'Only an owner or manager of this venue can reinstate staff' }, 403);
      if (staffRow.status !== 'leaver') return json({ ok: true, already: true, till: 'unchanged' });
      // 5.12.354: why they left goes too (back at work, it no longer applies).
      let { error: hrErr } = await admin.from('wf_staff').update({ status: 'active', leaver_date: null, leaver_type: null, leaver_reason: null }).eq('id', staffRow.id);
      if (hrErr && missingLeaverCols(hrErr)) ({ error: hrErr } = await admin.from('wf_staff').update({ status: 'active', leaver_date: null }).eq('id', staffRow.id));
      if (hrErr) return json({ error: hrErr.message }, 500);
      let till = 'none';
      if (staffRow.pos_user_id) {
        const { data: member } = await admin.from('staff_members').select('id, location_id, pin, active').eq('id', staffRow.pos_user_id).maybeSingle();
        if (member && member.active === false) {
          // Two people on one PIN makes till sign in ambiguous: never switch a clashing PIN back on.
          const { data: clash } = member.pin
            ? await admin.from('staff_members').select('id').eq('location_id', member.location_id).eq('pin', member.pin).eq('active', true).neq('id', member.id).limit(1)
            : { data: [] as any[] };
          if (clash?.length) till = 'pin_taken';
          else {
            const { error } = await admin.from('staff_members').update({ active: true }).eq('id', member.id);
            till = error ? 'failed' : 'restored';
          }
        } else if (member) till = 'restored';
      }
      await audit(staffRow, 'staff.reinstated', { status: 'leaver', leaver_date: staffRow.leaver_date }, { by: caller.name, till });
      return json({ ok: true, till, leftOn: staffRow.leaver_date || null });
    }

    // ── accept_invite: the emailed link lands here with their chosen password ──
    // ── invite_texts: the optional text box on the set up step, for whoever holds the invite link (US venues).
    //    Only the end of the number is shown: nobody has signed in yet. Nothing here means no box.
    if (action === 'invite_texts') {
      const token = String(body.token || '');
      if (!token) return json({ texts: null });
      const { data: rows } = await admin.from('wf_staff').select('*').eq('portal_invite_hash', await sha256(token)).neq('status', 'leaver').limit(1);
      const who = rows?.[0];
      if (!who || !who.portal_invite_expires || new Date(who.portal_invite_expires) < new Date()) return json({ texts: null });
      const box = await textBox(admin, who);
      return json({ texts: box && box.choice === null ? { phoneEnd: box.phoneEnd, words: box.words } : null });
    }

    if (action === 'accept_invite') {
      const token = String(body.token || ''); const password = String(body.password || '');
      if (!token) return json({ error: 'missing token' }, 400);
      // 12, matching the Supabase minimum Peter sets in docs/SECOND_STEP.md (was 8).
      if (password.length < 12) return json({ error: 'Password must be at least 12 characters' }, 400);
      const hash = await sha256(token);
      const { data: rows } = await admin.from('wf_staff').select('*').eq('portal_invite_hash', hash).limit(1);
      const staff = rows?.[0];
      if (!staff) return json({ error: 'This link is not valid — ask your manager to send a new one' }, 400);
      if (!staff.portal_invite_expires || new Date(staff.portal_invite_expires) < new Date()) {
        return json({ error: 'This link has expired — ask your manager to send a new one' }, 400);
      }
      if (staff.status === 'leaver') return json({ error: 'This account is closed' }, 403);
      // SECURITY (adversarial review, 7 Aug): before setting ANY password we
      // re-verify the target auth account. Two independent checks, because
      // wf_staff.email and portal_user_id are ordinary columns:
      //   1. the auth user's email must equal the staff record's email, so a
      //      swapped email can never redirect a password set;
      //   2. the account must not be a Back Office principal — BO users have
      //      their own recovery and must never be re-passworded from here.
      // Column-level writes are additionally blocked at the DB by
      // wf_staff_block_portal_cols_trg (20260806j).
      const guardTarget = async (uid: string) => {
        const { data: u } = await admin.auth.admin.getUserById(uid);
        const authEmail = String(u?.user?.email || '').toLowerCase();
        if (!authEmail || authEmail !== String(staff.email || '').toLowerCase()) {
          return 'This invite does not match the account on file — ask your manager to re-send it';
        }
        const [{ data: prof }, { data: locs }] = await Promise.all([
          admin.from('user_profiles').select('id, role, org_id, location_id').eq('id', uid).maybeSingle(),
          admin.from('user_locations').select('user_id').eq('user_id', uid).limit(1),
        ]);
        // 5.12.284: EVERY login has a user_profiles row (the database makes one), so "a row exists"
        // refused every member of staff who asked for a new password. A Back Office login is one
        // that can open something there (_shared/boPrincipal.js).
        if (isBackOfficeLogin(prof, !!locs?.length)) {
          return 'That email is a Back Office login. Sign in with your Back Office password, or reset it there.';
        }
        return null;
      };

      let userId = staff.portal_user_id as string | null;
      let existing = false;
      if (userId) {
        const bad = await guardTarget(userId);
        if (bad) return json({ error: bad }, 403);
        const { error } = await admin.auth.admin.updateUserById(userId, { password });
        if (error) return json({ error: error.message }, 400);
      } else {
        const { data: created, error } = await admin.auth.admin.createUser({
          email: staff.email, password, email_confirm: true,
          user_metadata: { staff_portal: true, staff_id: staff.id },
        });
        if (!error) {
          userId = created.user.id;
          // 5.12.286: a staff app login is NOT a Back Office login, and its profile says so from
          // its first second (no "owner" label, Back Office off). The database does the same once
          // 20270118a has run; this holds before that, and if that file is ever rolled back.
          const { error: labelErr } = await admin.from('user_profiles').update({ ...NO_ACCESS_PROFILE }).eq('id', userId);
          if (labelErr) console.error('[staff-portal] new login label:', labelErr.message);
        } else if (/already|registered|exists/i.test(error.message)) {
          // The email already has a ServOS account (e.g. an owner-operator who
          // is ALSO a Back Office user — one email is one account). The invite
          // link proves control of that inbox, which is exactly what password
          // recovery proves, so link the accounts and set the password they
          // just chose. That password now applies to the account everywhere.
          const { data: lk, error: lkErr } = await admin.auth.admin.generateLink({ type: 'magiclink', email: staff.email });
          if (lkErr || !lk?.user?.id) return json({ error: `Could not link the existing login: ${lkErr?.message || 'user lookup failed'}` }, 400);
          userId = lk.user.id;
          const bad = await guardTarget(userId);
          if (bad) return json({ error: bad }, 403);
          const { error: pwErr } = await admin.auth.admin.updateUserById(userId, { password });
          if (pwErr) return json({ error: pwErr.message }, 400);
          existing = true;
        } else {
          return json({ error: `Could not create the login: ${error.message}` }, 400);
        }
      }
      const { error: linkErr } = await admin.from('wf_staff')
        .update({ portal_user_id: userId, portal_invite_hash: null, portal_invite_expires: null })
        .eq('id', staff.id);
      if (linkErr) return json({ error: linkErr.message }, 500);
      await audit(staff, existing ? 'portal.login_linked' : 'portal.login_created', null, { email: staff.email, existingAccount: existing });
      // The text box on this step: saved only if it was shown. It never stops the login being made.
      if (typeof body.texts === 'boolean') {
        try { await saveTextChoice(admin, staff, body.texts, { words: String(body.texts_words || ''), phoneEnd: String(body.texts_phone_end || '') }); } catch (e) { console.error('[staff-portal] text choice:', (e as Error).message); }
      }
      return json({ ok: true, email: staff.email, existing });
    }

    // ── reset_start: forgot password. Same email, fresh link, no enumeration ──
    if (action === 'reset_start') {
      const email = String(body.email || '').trim().toLowerCase();
      if (email) {
        // .ilike() treated the input as a LIKE PATTERN: '%' matched every staff
        // row in every tenant and rotated a stranger's invite token. Exact match.
        const { data: rows } = await admin.from('wf_staff').select('*')
          .eq('email', email).neq('status', 'leaver').limit(1);
        if (rows?.[0]) { try { await issueInvite(rows[0], true); } catch (e) { console.error('[staff-portal] reset:', (e as Error).message); } }
      }
      return json({ ok: true }); // always
    }

    // ── everything below is the logged-in staff member ────────────────────────
    const staff = await staffFromJwt(req);
    if (!staff) return json({ error: 'not signed in' }, 401);

    // v5.11.101: claim, drop (can't do this shift / offer to a colleague), cancel, decline an offer,
    // set my weekly availability. The database judges every change (openShifts.ts).
    const swapAnswer = await handleSwapAction(admin, staff, action, body);
    if (swapAnswer) return json(swapAnswer.body, swapAnswer.status);

    // ── texts_set: turn work texts on or off, for themselves only (US venues) ──
    if (action === 'texts_set') {
      const r = await saveTextChoice(admin, staff, body.on === true, { words: String(body.words || ''), phoneEnd: String(body.phone_end || '') });
      if (r.error) return json({ error: r.error }, 400);
      return json({ ok: true, texts: await textBox(admin, staff) });
    }

    // ── clock_status / clock_punch: geofenced clocking from the staff app ────
    // The venue is ALWAYS staff.location_id, never anything the caller sends.
    if (action === 'clock_status') {
      // 5.12.54: the open sheet at ANY linked site, and where a clock in now would land.
      const ctx = await clockContext(staff);
      const open = ctx.open[0] ?? null;
      const pick = pickClockTarget({ now: Date.now(), records: ctx.clockRecords, shifts: ctx.shifts, open: ctx.open });
      const headOffice = ctx.clockRecords.length === 0;
      const hereLoc = open?.location_id || pick.target?.location_id || staff.location_id;
      const { data: vs } = await admin.from('wf_venue_settings')
        .select('clock_geofence, settings').eq('location_id', hereLoc).maybeSingle();
      const g = (vs?.clock_geofence ?? {}) as Record<string, unknown>;
      // 5.12.49: a US venue asks for cash tips at clock out (Workforce settings); never a UK venue.
      const { data: curRow } = await admin.from('locations').select('currency, timezone').eq('id', hereLoc).maybeSingle();
      const askCashTips = asksCashTips({ country: regionPack({ currency: curRow?.currency || 'GBP' }).country, settings: (vs as any)?.settings ?? null });
      return json({
        ok: true,
        ask_cash_tips: askCashTips,
        // 5.12.57 (batch 8): the clock times read on the venue's clock and its way, not the phone's
        venue_clock: { timezone: curRow?.timezone || null, currency: String(curRow?.currency || 'GBP').toUpperCase() },
        on_shift: !!open,
        on_break: !!open?.break_open_at,
        since: open?.clock_in ?? null,
        break_since: open?.break_open_at ?? null,
        // Whether to ask the phone for a location at all. The pin itself is
        // NEVER sent: the phone cannot be trusted with the fence it must pass.
        location_required: !!(g.enabled && typeof g.lat === 'number'),
        venue_name: (await admin.from('locations').select('name')
          .eq('id', staff.location_id).maybeSingle()).data?.name ?? null,
        // 5.12.54: where the open shift is, or where Clock in would land (a shift at a linked site),
        // or the sites to choose from when there is no shift.
        open_site: open ? (ctx.records.find((r) => r.id === open.staff_id)?.site ?? null) : null,
        clock_in_site: pick.target?.site ?? null,
        clock_in_shift: !!pick.target?.shift_id,
        ask_site: pick.askSite ?? null,
        no_shift_refused: pick.refused === 'no_shift',
        multi_site: ctx.records.length > 1,
        // 5.12.56: head office staff are paid their salary and do not clock in (no Clock in button).
        head_office: headOffice && !open,
        ...(headOffice && !open ? { head_office_words: HEAD_OFFICE_CLOCK_WORDS } : {}),
      });
    }

    if (action === 'clock_punch') {
      const kind = String(body.kind || '');
      if (!['in', 'out', 'break_start', 'break_end'].includes(kind)) {
        return json({ error: 'unknown punch' }, 400);
      }
      const fix = (body.fix ?? null) as Record<string, unknown> | null;
      const punchId = typeof body.punch_id === 'string' ? body.punch_id : null;

      // 5.12.54 (Peter, 3 Nov 2026): clock in lands at the site of the shift they are on, at any of their
      // linked sites (_shared/shiftClockTarget.js); no shift asks which site (or refuses, per site); one
      // open shift at a time. Clock out and breaks follow the open sheet, wherever it is.
      const ctx = await clockContext(staff);
      let tStaff = staff.id, tLoc = staff.location_id;
      if (kind === 'in') {
        // 5.12.56: head office staff do not clock in (checked here: workforce-clock's 409 reads as "already").
        if (ctx.clockRecords.length === 0 && !ctx.open[0]) return json({ ok: false, refused: true, head_office: true, reason: HEAD_OFFICE_CLOCK_WORDS }, 200);
        const pick = pickClockTarget({ now: Date.now(), records: ctx.clockRecords, shifts: ctx.shifts, open: ctx.open,
          chosenSite: typeof body.site_id === 'string' ? body.site_id : null });
        if (pick.openElsewhere) {
          return json({ ok: false, open_elsewhere: pick.openElsewhere,
            reason: `You are still clocked in at ${pick.openElsewhere.site}. Clock out there first.` }, 200);
        }
        if (pick.askSite) return json({ ok: false, ask_site: pick.askSite }, 200);
        if (pick.refused) return json({ ok: false, refused: true, reason: 'There is no shift for you right now. Ask a manager to add one, then clock in.' }, 200);
        tStaff = pick.target!.staff_id; tLoc = pick.target!.location_id;
      } else if (ctx.open[0]) {
        tStaff = ctx.open[0].staff_id; tLoc = ctx.open[0].location_id;
      }

      // Only clocking IN is fenced. See the note on judgeFence.
      const judged = kind === 'in'
        ? await judgeFence(tLoc, fix)
        : { verdict: 'not_enforced', distance_m: null, accuracy_m: null, allowed: true } as Verdict;

      const evidence = {
        location_id: tLoc, staff_id: tStaff, punch_id: punchId,
        kind, source: 'phone',
        distance_m: judged.distance_m, accuracy_m: judged.accuracy_m,
        verdict: judged.verdict, refused: !judged.allowed,
        platform: typeof body.platform === 'string' ? body.platform : null,
        app_version: typeof body.app_version === 'string' ? body.app_version : null,
      };

      if (!judged.allowed) {
        await recordClockEvent(evidence);
        // 5.12.311: the same refusal, said in feet or miles at a US venue (the check above is in metres).
        const { data: at } = judged.verdict === 'outside' ? await admin.from('locations').select('currency').eq('id', tLoc).maybeSingle() : { data: null };
        return json({ ok: false, refused: true, verdict: judged.verdict, reason: fenceReason(judged, at?.currency || null) }, 200);
      }

      // Every punch is executed by workforce-clock, through the service-role
      // seam. It owns shift linking, the pay-rate snapshot, statutory breaks
      // and the pay maths. An earlier version of this file inserted the
      // timesheet itself and got it wrong twice over: no org_id (NOT NULL, so
      // it threw) and no rate snapshot (so clock-out would have paid zero).
      // One implementation, always.
      const wcRes = await fetch(`${Deno.env.get('SUPABASE_URL')}/functions/v1/workforce-clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json',
                   Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''}` },
        body: JSON.stringify({ action: kind, staff_id: tStaff, location_id: tLoc,
          // 5.12.49: the cash tips they declared (workforce-clock keeps them only where the venue asks).
          ...(kind === 'out' && body.cash_tips !== undefined ? { cash_tips: body.cash_tips } : {}) }),
      }).catch(() => null);

      const wc = wcRes ? await wcRes.json().catch(() => ({})) : {};
      if (!wcRes || !wcRes.ok) {
        // 409 = already in that state; the phone should just resync, not error.
        if (wcRes?.status === 409) { await recordClockEvent(evidence); return json({ ok: true, already: true }); }
        await recordClockEvent({ ...evidence, refused: true, verdict: 'error' });
        if (wcRes?.status === 400 && wc?.field === 'cash_tips') return json({ error: wc.error, field: 'cash_tips' }, 200);
        return json({ error: wc?.error || 'Could not record that punch. Try again.' }, 502);
      }

      // Provenance for the timesheet screen: which punches came from a phone.
      const { data: sheet } = await admin.from('wf_timesheets')
        .select('id').eq('staff_id', tStaff)
        .order('clock_in', { ascending: false }).limit(1).maybeSingle();
      if (sheet?.id) {
        const stamp: Record<string, unknown> = kind === 'in'
          ? { clock_in_source: 'phone', punch_id: punchId }
          : kind === 'out' ? { clock_out_source: 'phone' } : {};
        if (Object.keys(stamp).length) {
          await admin.from('wf_timesheets').update(stamp).eq('id', sheet.id);
        }
      }
      await recordClockEvent({ ...evidence, timesheet_id: sheet?.id ?? null });
      return json({ ok: true, kind, site: ctx.records.find((r) => r.id === tStaff)?.site ?? null, ...wc });
    }

    if (action === 'snapshot') {
      const today = new Date().toISOString().slice(0, 10);
      const horizon = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
      const monthAgo = new Date(Date.now() - 28 * 86400000).toISOString();
      const fortnightAgo = new Date(Date.now() - 14 * 86400000).toISOString();
      // 5.12.54: timesheets, announcements and training from every site the person is linked at.
      const sctx = await clockContext(staff);
      const myIds = sctx.records.map((r) => r.id);
      const myLocs = [...new Set(sctx.records.map((r) => r.location_id))];
      const siteOfRec = Object.fromEntries(sctx.records.map((r) => [r.id, r.site]));
      const siteOfLoc = Object.fromEntries(sctx.records.map((r) => [r.location_id, r.site]));
      const [{ data: shifts }, { data: ts }, { data: ann }, { data: onbRows }, { data: trainRows }] = await Promise.all([
        admin.from('wf_shifts').select('id, shift_date, start_time, finish_time, break_mins, section, status, role_key')
          .eq('staff_id', staff.id).eq('status', 'published').gte('shift_date', today).lte('shift_date', horizon)
          .order('shift_date').limit(50),
        admin.from('wf_timesheets').select('clock_in, clock_out, break_taken, actual_hours, pay_amount, status, staff_id')
          .in('staff_id', myIds).gte('clock_in', monthAgo).order('clock_in', { ascending: false }).limit(60),
        admin.from('wf_announcements').select('body, audience, author_name, created_at, location_id')
          .in('location_id', myLocs).gte('created_at', fortnightAgo)
          .order('created_at', { ascending: false }).limit(20),
        admin.from('wf_onboarding').select('*').eq('staff_id', staff.id)
          .order('created_at', { ascending: false }).limit(1),
        admin.from('wf_training_assignments')
          .select('id, module_id, assigned_at, due_date, tasks_done, opened_files, attested_at, completed_at, status, wf_training_modules(name, description, content, tasks, attachments)')
          .in('staff_id', myIds).order('due_date', { ascending: true }).limit(50),
      ]);
      // Each line says which site it is from when the person works at more than one.
      if (sctx.records.length > 1) {
        (ts ?? []).forEach((t: any) => { t.site = siteOfRec[t.staff_id] ?? null; });
        (ann ?? []).forEach((a: any) => { a.site = siteOfLoc[a.location_id] ?? null; });
      }
      // Their leave, accrued holiday and pay rate — small follow-ups, not worth
      // widening the main Promise.all's failure surface.
      const [{ data: leave }, { data: accrual }, { data: roleRow }] = await Promise.all([
        admin.from('wf_time_off').select('id, type, start_date, end_date, days, note, status, created_at')
          .in('staff_id', myIds).order('created_at', { ascending: false }).limit(20),
        // 5.12.55: one balance, earned at every linked site.
        admin.from('wf_holiday_accrual').select('accrued_hours').in('staff_id', myIds).limit(5000),
        staff.role_key
          ? admin.from('wf_roles').select('base_rate, salary_annual').eq('location_id', staff.location_id).eq('key', staff.role_key).maybeSingle()
          : Promise.resolve({ data: null }),
      ]);
      // v5.11.101: the venue's region (money, dates, which payroll fields), open shifts and swaps,
      // and my weekly availability. Isolated: a failure here never takes the rest of the app down.
      const venue = await venueFacts(admin, staff.location_id);
      const pack = regionPack({ currency: venue.currency });
      // 5.12.61: blocked periods at the site a request lands at (the primary location, 5.12.55),
      // from today on, each with the words the refusal would read. Isolated: never takes the app down.
      let blocks: any[] = [];
      try {
        let blockLoc = staff.location_id;
        if (staff.person_id) {
          const { data: lr } = await admin.from('wf_staff').select('id, location_id, primary_venue_id, created_at, status').eq('org_id', staff.org_id).eq('person_id', staff.person_id);
          blockLoc = primaryRecord(lr ?? [])?.location_id || blockLoc;
        }
        const { data: vsBlock } = await admin.from('wf_venue_settings').select('settings').eq('location_id', blockLoc).maybeSingle();
        const bv = blockLoc === staff.location_id ? venue : await venueFacts(admin, blockLoc);
        blocks = upcomingBlocks((vsBlock as any)?.settings ?? null, bv.todayIso)
          .map((b: any) => ({ from: b.from, to: b.to, note: b.note, words: blockWords(b, bv.country === 'US' ? 'PTO' : 'holiday', bv.currency) }));
      } catch (e) { console.error('[staff-portal] leave blocks:', (e as Error).message); }
      let swapPart: any = { swaps: null, availability: { perDay: [] } };
      try { swapPart = await swapsSnapshot(admin, staff, venue); }
      catch (e) { console.error('[staff-portal] swaps snapshot:', (e as Error).message); }
      const accruedHours = (accrual ?? []).reduce((a: number, r: any) => a + (Number(r.accrued_hours) || 0), 0);
      // 5.12.89: documents they are asked to send again (rejected with the manager's reason, expired,
      // or a manager pressed Resend), at every site they work at. Isolated: never takes the app down.
      let docRequests: any[] = [];
      try {
        const { data: myDocs, error: docErr } = await admin.from('wf_documents').select('*').in('staff_id', myIds).limit(200);
        if (docErr) throw new Error(docErr.message);
        docRequests = docRequestsFor(myDocs ?? [], venue.todayIso).map((r: any) => {
          const label = docLabel(r.type);
          return { ...r, label, ...requestWords(r.reason, label) };
        });
      } catch (e) { console.error('[staff-portal] document requests:', (e as Error).message); }
      const payRate = staff.rate_override != null
        ? { kind: 'hourly', rate: Number(staff.rate_override), source: 'personal' }
        : roleRow?.base_rate != null
          ? { kind: 'hourly', rate: Number(roleRow.base_rate), source: 'position' }
          : roleRow?.salary_annual != null
            ? { kind: 'salary', annual: Number(roleRow.salary_annual), source: 'position' }
            : null;

      // Onboarding to-dos THEY can act on. Mirrors the BO's evidence-derived
      // statuses (WfOnboarding normalizeCase): meta is the truth, steps a cache.
      const onb = onbRows?.[0] ?? null;
      let onboarding = null;
      if (onb) {
        const meta = onb.meta || {};
        const signed = !!meta.signature;
        const contractReady = !!(meta.contractHtml || meta.contractPath);
        const steps = [
          { key: 'offer', label: 'Offer letter', done: !!meta.offerAccepted || !!meta.offerSentAt },
          {
            key: 'contract', label: 'Sign your contract', done: signed,
            action: !signed && contractReady && meta.signToken ? 'sign' : null,
            signUrl: !signed && contractReady && meta.signToken ? `${APP_BASE}/sign/${meta.signToken}` : null,
            waiting: !signed && !contractReady ? 'Your manager is preparing it' : null,
          },
          // v5.11.101: the work document follows the venue (Right to Work in the UK, Form I-9 in the US).
          { key: 'rtw', label: `Upload your ${pack.workDocLabel}`, done: !!meta.rtwPath, action: !meta.rtwPath ? 'rtw' : null },
          // 5.12.85: their date of birth and NI number (SSN last 4 in the US), typed on the Me tab. For
          // the person only: openOnboardingSteps and the database judge never count it, so it cannot
          // block a shift claim.
          { key: 'idDetails', ...idDetailsStep(staff, pack), action: idDetailsStep(staff, pack).done ? null : 'details' },
          // A US venue pays through its payroll provider, which holds bank details: no bank step.
          ...(pack.bankDetails ? [{ key: 'bank', label: 'Add your bank details', done: !!meta.bankMasked || !!staff.bank_account_masked, action: (!meta.bankMasked && !staff.bank_account_masked) ? 'bank' : null }] : []),
          { key: 'posUser', label: 'POS access', done: !!staff.pos_user_id, waiting: !staff.pos_user_id ? 'Your manager sets this up' : null },
        ];
        onboarding = { open: steps.some(s => !s.done), steps };
      }

      const training = (trainRows ?? []).map((a: any) => {
        const mod = a.wf_training_modules || {};
        const doneIds = new Set((Array.isArray(a.tasks_done) ? a.tasks_done : []).map((t: any) => t.taskId));
        const openedIds = new Set((Array.isArray(a.opened_files) ? a.opened_files : []).map((f: any) => f.fileId));
        return {
          id: a.id,
          name: mod.name, description: mod.description,
          content: mod.content || null,
          // File PATHS never reach the client — only ids and names. The app asks
          // training_file_url for a short-lived signed URL per file, which is
          // also how "they actually opened it" gets recorded.
          files: (Array.isArray(mod.attachments) ? mod.attachments : []).map((f: any) => ({ id: f.id, name: f.name, opened: openedIds.has(f.id) })),
          tasks: (Array.isArray(mod.tasks) ? mod.tasks : []).map((t: any) => ({ id: t.id, title: t.title, detail: t.detail || null, done: doneIds.has(t.id) })),
          due: a.due_date, completedAt: a.completed_at, status: a.status,
          attestedAt: a.attested_at || null,
          overdue: a.status !== 'complete' && a.due_date && a.due_date < today,
        };
      });
      // Audience filter: all | their role | their section(s) — mirrors the clock.
      const roleLc = String(staff.role_key || '').toLowerCase();
      const mySections = new Set(staff.section_ids || []);
      const announcements = (ann ?? []).filter((a: any) => {
        const k = a.audience?.kind;
        if (!k || k === 'all') return true;
        if (k === 'role') return String(a.audience?.value || '').toLowerCase() === roleLc;
        if (k === 'section') return mySections.has(a.audience?.value);
        return false;
      }).slice(0, 10).map((a: any) => ({ body: a.body, author: a.author_name, at: a.created_at, site: a.site ?? null }));
      return json({
        ok: true,
        me: {
          name: staff.name, role: staff.role_key, email: staff.email, mobile: staff.mobile,
          startDate: staff.start_date, address: staff.address || null,
          emergencyContact: staff.emergency_contact || null,
          bankMasked: staff.bank_account_masked || null, bankSortCode: staff.bank_sort_code || null,
          bankAccountName: staff.bank_account_name || null,
          // 5.12.85: their own date of birth and ID number (support ticket 20 Nov 2026: the app never
          // showed them). The ID number follows the venue: NI number in the UK, SSN last 4 in the US,
          // none in Ireland. It is their own record, so they see it in full.
          dob: staff.dob || null,
          idNumberKind: idNumberKind(pack),
          niNumber: idNumberKind(pack) === 'ni' ? (staff.ni_number || null) : undefined,
          ssnLast4: idNumberKind(pack) === 'ssn4' ? (staff.ssn_last4 || null) : undefined,
        },
        // 5.12.38: their published shifts at every site they work at (linked records), each with its site.
        shifts: [
          ...(shifts ?? []).map((s: any) => ({ id: s.id, roleKey: s.role_key || null, date: s.shift_date, start: String(s.start_time || '').slice(0, 5), finish: String(s.finish_time || '').slice(0, 5), breakMins: s.break_mins || 0, section: s.section })),
          ...(await linkedShiftsFor(admin, staff, today, horizon, { published: true })).map((s: any) => ({ id: s.id, roleKey: s.roleKey, date: s.date, start: s.start, finish: s.finish, breakMins: s.breakMins, section: s.section, site: s.site, otherSite: true })),
        ].sort((a: any, b: any) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.start < b.start ? -1 : a.start > b.start ? 1 : 0)),
        timesheets: (ts ?? []).map((t: any) => ({ in: t.clock_in, out: t.clock_out, breakMins: t.break_taken || 0, hours: t.actual_hours != null ? Number(t.actual_hours) : null, pay: t.pay_amount != null ? Number(t.pay_amount) : null, status: t.status, site: t.site ?? null })),
        announcements,
        onboarding,
        docRequests,
        training,
        leave: {
          accruedHours: Math.round(accruedHours * 100) / 100,
          requests: (leave ?? []).map((l: any) => ({ id: l.id, type: l.type, from: l.start_date, to: l.end_date, days: l.days != null ? Number(l.days) : null, note: l.note, status: l.status, at: l.created_at })),
          blocks,
        },
        payRate,
        region: regionForApp(venue),
        texts: await textBox(admin, staff),   // US venues: the work texts box, or null
        swaps: swapPart.swaps,
        availability: swapPart.availability,
      });
    }

    // ── training_tick: tick/untick one task; completion stamped server-side ──
    if (action === 'training_tick') {
      const { data: a } = await admin.from('wf_training_assignments')
        .select('*, wf_training_modules(name, tasks)').eq('id', body.assignment_id).eq('staff_id', staff.id).maybeSingle();
      if (!a) return json({ error: 'assignment not found' }, 404);
      const taskIds = (Array.isArray(a.wf_training_modules?.tasks) ? a.wf_training_modules.tasks : []).map((t: any) => t.id);
      if (!taskIds.includes(body.task_id)) return json({ error: 'task not found' }, 404);
      let done = (Array.isArray(a.tasks_done) ? a.tasks_done : []).filter((t: any) => taskIds.includes(t.taskId));
      done = done.filter((t: any) => t.taskId !== body.task_id);
      if (body.done !== false) done.push({ taskId: body.task_id, at: new Date().toISOString() });
      // Ticks track PROGRESS only. Completion is the ATTESTATION (training_attest)
      // — the person's formal agreement, never an implicit side effect. But a
      // tick after attestation must not silently un-complete anything either.
      if (a.attested_at) return json({ error: 'This training is already completed and agreed' }, 400);
      const { error } = await admin.from('wf_training_assignments').update({ tasks_done: done }).eq('id', a.id);
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true });
    }

    // ── training_file_url: open one training material. Serves a short-lived
    //    signed URL AND records the open — the evidence the attestation needs. ──
    if (action === 'training_file_url') {
      const { data: a } = await admin.from('wf_training_assignments')
        .select('id, opened_files, wf_training_modules(attachments, location_id)')
        .eq('id', body.assignment_id).eq('staff_id', staff.id).maybeSingle();
      if (!a) return json({ error: 'assignment not found' }, 404);
      const file = (Array.isArray(a.wf_training_modules?.attachments) ? a.wf_training_modules.attachments : []).find((f: any) => f.id === body.file_id);
      // 5.12.349: only a training file of the module's own site, never a staff paper the path was pointed at.
      const trainingPath = trainingPathFor(file?.path, a.wf_training_modules?.location_id);
      if (!trainingPath) return json({ error: 'file not found' }, 404);
      const { data: signed, error } = await admin.storage.from('wf-documents').createSignedUrl(trainingPath, 300);
      if (error) return json({ error: error.message }, 500);
      const opened = (Array.isArray(a.opened_files) ? a.opened_files : []).filter((f: any) => f.fileId !== file.id);
      opened.push({ fileId: file.id, at: new Date().toISOString() });
      await admin.from('wf_training_assignments').update({ opened_files: opened }).eq('id', a.id);
      return json({ ok: true, url: signed.signedUrl });
    }

    // ── training_attest: the formal agreement — "I have completed and
    //    understood this training." Refused until every material was opened
    //    and every checklist item ticked. Stamped with name + time, audited. ──
    if (action === 'training_attest') {
      if (body.agree !== true) return json({ error: 'Check the agreement box first' }, 400);
      const { data: a } = await admin.from('wf_training_assignments')
        .select('*, wf_training_modules(name, tasks, attachments)')
        .eq('id', body.assignment_id).eq('staff_id', staff.id).maybeSingle();
      if (!a) return json({ error: 'assignment not found' }, 404);
      if (a.attested_at) return json({ ok: true, alreadyDone: true });
      const files = Array.isArray(a.wf_training_modules?.attachments) ? a.wf_training_modules.attachments : [];
      const openedIds = new Set((Array.isArray(a.opened_files) ? a.opened_files : []).map((f: any) => f.fileId));
      const unopened = files.filter((f: any) => !openedIds.has(f.id));
      if (unopened.length) return json({ error: `Open every material first — not yet opened: ${unopened.map((f: any) => f.name).join(', ')}` }, 400);
      const taskIds = (Array.isArray(a.wf_training_modules?.tasks) ? a.wf_training_modules.tasks : []).map((t: any) => t.id);
      const doneIds = new Set((Array.isArray(a.tasks_done) ? a.tasks_done : []).map((t: any) => t.taskId));
      if (taskIds.some((id: string) => !doneIds.has(id))) return json({ error: 'Check off every checklist item first' }, 400);
      const now = new Date().toISOString();
      const attestation = { name: staff.name, at: now };
      const { error } = await admin.from('wf_training_assignments')
        .update({ attested_at: now, attestation, status: 'complete', completed_at: a.completed_at || now })
        .eq('id', a.id);
      if (error) return json({ error: error.message }, 500);
      await audit(staff, 'training.attested', null, { module: a.wf_training_modules?.name, assignment: a.id, attestation });
      try {
        await admin.from('activity_events').insert({
          location_id: staff.location_id, kind: 'staff', severity: 'info',
          title: `${staff.name} completed training: ${a.wf_training_modules?.name || 'a module'}`,
          body: 'Agreed as completed and understood, from the staff app.',
          ref_type: 'wf_training_assignments', ref_id: String(a.id), actor_name: `${staff.name} (staff app)`,
        });
      } catch { /* best effort */ }
      return json({ ok: true });
    }

    // ── timeoff_request: lands as 'pending' in BO Leave AND Manager approvals ──
    if (action === 'timeoff_request') {
      const from = String(body.from || ''); const to = String(body.to || from);
      const type = ['holiday', 'sick', 'unpaid', 'parental'].includes(body.type) ? body.type : 'holiday';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to) || to < from) {
        return json({ error: 'Pick valid dates' }, 400);
      }
      const days = Math.round((new Date(to + 'T00:00:00').getTime() - new Date(from + 'T00:00:00').getTime()) / 86400000) + 1;
      if (days > 60) return json({ error: 'That is more than 60 days — talk to your manager directly' }, 400);
      // 5.12.55: time off is taken at the person's primary location (_shared/primaryLocation.js).
      let homeRec = { id: staff.id, location_id: staff.location_id };
      if (staff.person_id) {
        const { data: lr } = await admin.from('wf_staff').select('id, location_id, primary_venue_id, created_at, status')
          .eq('org_id', staff.org_id).eq('person_id', staff.person_id);
        homeRec = primaryRecord(lr ?? []) || homeRec;
      }
      // 5.12.61: a blocked period at the site the request lands at refuses planned leave in words.
      {
        const { data: vsHome } = await admin.from('wf_venue_settings').select('settings').eq('location_id', homeRec.location_id).maybeSingle();
        const block = blockFor((vsHome as any)?.settings ?? null, from, to, type);
        if (block) {
          const home = await venueFacts(admin, homeRec.location_id);
          return json({ error: blockWords(block, home.country === 'US' ? 'PTO' : 'holiday', home.currency), code: 'blocked' }, 400);
        }
      }
      const { error } = await admin.from('wf_time_off').insert({
        location_id: homeRec.location_id, org_id: staff.org_id, staff_id: homeRec.id,
        type, start_date: from, end_date: to, days, note: String(body.note || '').slice(0, 500) || null, status: 'pending',
      });
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true });
    }

    // ── RTW upload from their phone: signed upload URL, then registration ──────
    if (action === 'rtw_upload_url') {
      const ext = String(body.ext || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'jpg';
      const path = `${staff.location_id}/${staff.id}/RTW-${Date.now()}.${ext}`;
      const { data, error } = await admin.storage.from('wf-documents').createSignedUploadUrl(path);
      if (error) return json({ error: error.message }, 500);
      return json({ ok: true, path, uploadUrl: data.signedUrl, token: data.token });
    }
    if (action === 'rtw_submit') {
      const path = String(body.path || '');
      if (!path.startsWith(`${staff.location_id}/${staff.id}/`)) return json({ error: 'invalid path' }, 400);
      // Mirrors the manager-side upload exactly: one current doc per person per
      // type, lands 'pending' — a manager approves it in Compliance (that IS
      // the RTW check), and the onboarding step follows the evidence.
      // v5.11.101: the work document follows the venue: 'RTW' in the UK, 'I9' (Form I-9) in the US.
      const workDoc = regionPack({ currency: (await venueFacts(admin, staff.location_id)).currency }).requiredDocs[0];
      const { data: existingDoc } = await admin.from('wf_documents').select('id')
        .eq('staff_id', staff.id).eq('type', workDoc).limit(1);
      const docRow = { location_id: staff.location_id, org_id: staff.org_id, staff_id: staff.id, type: workDoc, file_url: path, status: 'pending', updated_at: new Date().toISOString() };
      const w = existingDoc?.[0]
        ? await admin.from('wf_documents').update(docRow).eq('id', existingDoc[0].id)
        : await admin.from('wf_documents').insert(docRow);
      if (w.error) return json({ error: w.error.message }, 500);
      const { data: onbRow } = await admin.from('wf_onboarding').select('*').eq('staff_id', staff.id)
        .order('created_at', { ascending: false }).limit(1);
      if (onbRow?.[0]) {
        const meta = { ...(onbRow[0].meta || {}), rtwPath: path };
        const steps = (onbRow[0].steps || []).map((st: any) => st.key === 'rtw' ? { ...st, status: 'complete', completedAt: new Date().toISOString() } : st);
        await admin.from('wf_onboarding').update({ meta, steps }).eq('id', onbRow[0].id);
      }
      await audit(staff, 'portal.rtw_uploaded', null, { path });
      return json({ ok: true });
    }

    // ── 5.12.89: a document they were asked for again (rejected, expired, or Resend), from their
    //    phone. The same two steps as the first Right to Work upload, for any document of theirs:
    //    a signed upload address, then the row goes back to 'pending' for a manager to review. The
    //    reason and the Resend stamp are cleared: it has been answered. ──
    if (action === 'doc_upload_url' || action === 'doc_submit') {
      const sctxDoc = await clockContext(staff);
      const mine = new Set(sctxDoc.records.map((r) => r.id));
      const { data: doc } = await admin.from('wf_documents').select('*').eq('id', String(body.doc_id || '')).maybeSingle();
      if (!doc || !mine.has(doc.staff_id)) return json({ error: 'document not found' }, 404);
      if (/^signed(Offer|Contract)$/.test(String(doc.type))) return json({ error: 'A signed copy is kept by ServOS and cannot be replaced' }, 400);   // 5.12.350
      // Only a document that is being asked for (rejected, expired, or a manager pressed Resend). An
      // approved, in date document cannot be swapped or sent back to review from the phone.
      const docVenue = await venueFacts(admin, doc.location_id);
      if (!requestReason(doc, docVenue.todayIso)) return json({ error: 'This document is not being asked for. Ask your manager if you need to replace it.' }, 400);
      const folder = `${doc.location_id}/${doc.staff_id}/`;
      if (action === 'doc_upload_url') {
        const path = `${folder}${docFileName(doc.type, Date.now(), body.ext)}`;
        const { data, error } = await admin.storage.from('wf-documents').createSignedUploadUrl(path);
        if (error) return json({ error: error.message }, 500);
        return json({ ok: true, path, uploadUrl: data.signedUrl, token: data.token });
      }
      const path = String(body.path || '');
      if (!path.startsWith(folder) || path.includes('..')) return json({ error: 'invalid path' }, 400);
      const nowIso = new Date().toISOString();
      const base = { file_url: path, status: 'pending', verified_by: null, verified_at: null, updated_at: nowIso };
      let w = await admin.from('wf_documents').update({ ...base, review_note: null, requested_at: null, requested_by: null }).eq('id', doc.id);
      if (w.error && /review_note|requested_at|requested_by|42703|PGRST204/i.test(`${w.error.code || ''} ${w.error.message || ''}`)) {
        w = await admin.from('wf_documents').update(base).eq('id', doc.id);
      }
      if (w.error) return json({ error: w.error.message }, 500);
      // The work document also feeds onboarding: keep its evidence pointing at the newest file.
      const workDoc = regionPack({ currency: docVenue.currency }).requiredDocs[0];
      if (doc.type === workDoc) {
        const { data: onbRow } = await admin.from('wf_onboarding').select('*').eq('staff_id', doc.staff_id)
          .order('created_at', { ascending: false }).limit(1);
        if (onbRow?.[0]) {
          const meta = { ...(onbRow[0].meta || {}), rtwPath: path };
          await admin.from('wf_onboarding').update({ meta }).eq('id', onbRow[0].id);
        }
      }
      await audit(staff, 'portal.document_uploaded', { status: doc.status, file_url: doc.file_url }, { doc_id: doc.id, type: doc.type, path });
      return json({ ok: true });
    }

    if (action === 'update_details') {
      const p = body.patch || {};
      const patch: Record<string, unknown> = {};
      const before: Record<string, unknown> = {};
      if (p.address !== undefined) {
        // 5.12.89 (HR feedback, 23 Nov 2026): a CHANGED UK address must carry its postcode (payroll
        // needs it). An unchanged old address is never refused, so the rest of the form still saves.
        const nextAddress = String(p.address || '').trim().slice(0, 500);
        const addrBad = addressChangeProblem(nextAddress, staff.address, regionPack({ currency: (await venueFacts(admin, staff.location_id)).currency }).country);
        if (addrBad) return json({ error: addrBad }, 400);
        before.address = staff.address; patch.address = nextAddress || null;
      }
      if (p.emergencyContact !== undefined) {
        before.emergency_contact = staff.emergency_contact;
        const ec = p.emergencyContact || {};
        patch.emergency_contact = (ec.name || ec.phone || ec.relationship)
          ? { name: ec.name || null, phone: ec.phone || null, relationship: ec.relationship || null } : null;
      }
      // 5.12.85: date of birth and ID number. A bad value is refused with the same words the app
      // shows; blank clears. Replacing an EXISTING ID number raises the manager alert the bank change
      // raises (payroll fraud vector); a first fill does not.
      let idReplaced: string | null = null;
      if (p.dob !== undefined) {
        const dobBad = dobProblem(p.dob);
        if (dobBad) return json({ error: dobBad }, 400);
        before.dob = staff.dob; patch.dob = String(p.dob || '').trim() || null;
      }
      if (p.niNumber !== undefined || p.ssnLast4 !== undefined) {
        const kind = idNumberKind(regionPack({ currency: (await venueFacts(admin, staff.location_id)).currency }));
        if (p.niNumber !== undefined && kind !== 'ni') return json({ error: 'This venue does not use a National Insurance number' }, 400);
        if (p.ssnLast4 !== undefined && kind !== 'ssn4') return json({ error: 'This venue does not use an SSN' }, 400);
        if (kind === 'ni') {
          const bad = niProblem(p.niNumber);
          if (bad) return json({ error: bad }, 400);
          const next = normaliseNi(p.niNumber) || null;
          if (staff.ni_number && next && next !== normaliseNi(staff.ni_number)) idReplaced = ID_WORDS.ni;
          before.ni_number = staff.ni_number ? `****${String(staff.ni_number).slice(-3)}` : null;   // never the full number in the audit row
          patch.ni_number = next;
        } else {
          const bad = ssnLast4Problem(p.ssnLast4);
          if (bad) return json({ error: bad }, 400);
          const next = String(p.ssnLast4 || '').replace(/\D/g, '') || null;
          if (staff.ssn_last4 && next && next !== staff.ssn_last4) idReplaced = ID_WORDS.ssn4;
          before.ssn_last4 = staff.ssn_last4 || null;
          patch.ssn_last4 = next;
        }
      }
      let bankChanged = false;
      if (p.bank !== undefined && !regionPack({ currency: (await venueFacts(admin, staff.location_id)).currency }).bankDetails) {
        return json({ error: 'Your payroll provider holds your bank details. Ask your manager.' }, 400);
      }
      if (p.bank !== undefined) {
        const digits = String(p.bank.account || '').replace(/\D/g, '');
        const sort = String(p.bank.sortCode || '').replace(/[^0-9]/g, '').replace(/(\d{2})(\d{2})(\d{2})/, '$1-$2-$3');
        if (digits.length < 6 || !/^\d{2}-\d{2}-\d{2}$/.test(sort)) return json({ error: 'Enter a valid sort code and account number' }, 400);
        before.bank = { sort: staff.bank_sort_code, masked: staff.bank_account_masked };
        patch.bank_sort_code = sort;
        patch.bank_account = digits;
        patch.bank_account_masked = `****${digits.slice(-4)}`;
        patch.bank_account_name = String(p.bank.accountName || '').trim() || null;
        bankChanged = true;
      }
      if (!Object.keys(patch).length) return json({ error: 'nothing to update' }, 400);
      const { error } = await admin.from('wf_staff').update(patch).eq('id', staff.id);
      if (error) return json({ error: error.message }, 500);
      await audit(staff, bankChanged ? 'portal.bank_changed' : idReplaced ? 'portal.id_number_changed' : 'portal.details_changed', before, {
        ...patch, bank_account: undefined,  // never the full account number in the audit row
        ...(patch.ni_number !== undefined ? { ni_number: patch.ni_number ? `****${String(patch.ni_number).slice(-3)}` : null } : {}),
      });
      if (idReplaced && !bankChanged) {
        // 5.12.85: an ID number that was already on file has been swapped from the staff app. Same
        // manager-only alert as a bank change (ops_alerts: Manager app and BO Operations, never a till).
        try {
          await admin.from('ops_alerts').insert({
            location_id: staff.location_id, org_id: staff.org_id, type: 'staff_change', severity: 'major',
            title: `${staff.name} changed their ${idReplaced}`,
            body: `Updated from the staff app. Check it against their documents before the next pay run.`,
            source_type: 'wf_staff', source_id: staff.id, target_role: 'manager',
          });
        } catch (e) { console.error('[staff-portal] ops alert:', (e as Error).message); }
      }
      if (bankChanged) {
        // Bank swaps are THE payroll fraud vector — but that is a MANAGER
        // concern, not a till one (Peter, 6 Aug: "shouldn't go to the POS").
        // ops_alerts surfaces in the Manager app (Need-you-now count + alerts
        // list with acknowledge) and BO Operations; tills never see it.
        try {
          await admin.from('ops_alerts').insert({
            location_id: staff.location_id, org_id: staff.org_id, type: 'staff_change', severity: 'major',
            title: `${staff.name} changed their bank details`,
            body: `Updated from the staff app. New account ending ${String(patch.bank_account_masked).slice(-4)}. If this wasn't them, act before the next pay run.`,
            source_type: 'wf_staff', source_id: staff.id, target_role: 'manager',
          });
        } catch (e) { console.error('[staff-portal] ops alert:', (e as Error).message); }
        // Close the onboarding "bank details" step if a case is open — the case
        // derives from evidence, and the evidence now exists.
        try {
          const { data: onbRow } = await admin.from('wf_onboarding').select('*').eq('staff_id', staff.id)
            .order('created_at', { ascending: false }).limit(1);
          if (onbRow?.[0] && !(onbRow[0].meta || {}).bankMasked) {
            const meta = { ...(onbRow[0].meta || {}), bankMasked: patch.bank_account_masked, bankCapturedAt: new Date().toISOString() };
            const steps = (onbRow[0].steps || []).map((st: any) => st.key === 'bank' ? { ...st, status: 'complete', completedAt: new Date().toISOString() } : st);
            await admin.from('wf_onboarding').update({ meta, steps }).eq('id', onbRow[0].id);
          }
        } catch { /* best effort */ }
      }
      return json({ ok: true });
    }

    return json({ error: `unknown action: ${action}` }, 400);
  } catch (e) {
    console.error('[staff-portal]', e);
    return json({ error: (e as Error).message || 'server error' }, 500);
  }
});
